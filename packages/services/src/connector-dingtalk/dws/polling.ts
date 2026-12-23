import { ConnectorError } from "@mcode/shared";
import type {
  MessageRange,
  RemoteConversation,
  RemoteMessage,
  RemoteMessageBatch,
} from "../../connectors/messages.js";
import { isObject, type JsonObject, optionalText, requireList, requireObject } from "../shape.js";
import type { DwsClient, RunOptions } from "./client.js";
import { dws } from "./commands.js";
import { type Conversations, readAll } from "./conversations.js";
import { type SelfIds, toMessage } from "./messageShape.js";
import { People } from "./people.js";
import { DwsFailure } from "./report.js";
import type { SelfIdentity } from "./self.js";

const CONVERSATION_TIMEOUT_MS = 180_000;
/** 只能逐个会话读时，一次最多读这么多个；再多就说明这个账号没有权益根本收不全。 */
const MAX_CONVERSATIONS = 200;
/** 只有刚收到的消息会自动回复，更早的不用去查发送者是不是真人。 */
const RECENT_MS = 60 * 60_000;

/** 读完一段时间里的全部消息。中途任何失败都抛错，不会把没读全的当成读完。 */
export class MessagePolling {
  /** 账号没有“消息搜索权益”，这次会话里不再试整体搜索。 */
  private unentitled = false;
  private readonly people: People;

  constructor(
    private readonly client: DwsClient,
    private readonly conversations: Conversations,
    private readonly self: SelfIdentity,
  ) {
    this.people = new People(client);
  }

  async *poll(range: MessageRange, signal: AbortSignal): AsyncGenerator<RemoteMessageBatch> {
    const options: RunOptions = { signal, priority: "background" };
    const self = await this.self.ids(options);
    const mentions = new Mentions(this.client, range, options);
    if (!this.unentitled) {
      try {
        yield* this.everything(range, self, mentions, options);
        return;
      } catch (error) {
        if (!(error instanceof DwsFailure) || error.kind !== "unentitled") throw error;
        this.unentitled = true;
      }
    }
    yield* this.oneByOne(range, self, mentions, options);
  }

  private async *everything(
    range: MessageRange,
    self: SelfIds,
    mentions: Mentions,
    options: RunOptions,
  ): AsyncGenerator<RemoteMessageBatch> {
    for await (const result of readAll(
      this.client,
      (cursor) => dws.listMessages(range.from, range.to, cursor),
      options,
    )) {
      const groups = requireList(result, "conversationMessagesList").map(requireObject);
      const homes = await this.conversations.homesOf(groups, options);
      const messages: RemoteMessage[] = [];
      for (const [index, group] of groups.entries())
        for (const raw of requireList(group, "messages"))
          messages.push(
            await this.complete(toMessage(raw, homes[index]!, self), mentions, options),
          );
      yield { messages, gaps: [] };
    }
  }

  /** 没有权益时的退路：最近有新消息的会话一个一个读。 */
  private async *oneByOne(
    range: MessageRange,
    self: SelfIds,
    mentions: Mentions,
    options: RunOptions,
  ): AsyncGenerator<RemoteMessageBatch> {
    const active: RemoteConversation[] = [];
    for await (const batch of this.conversations.list(options))
      for (const { conversation, lastMessageAt } of batch)
        // 平台没给最后一条的时间就不能跳过；时间只到秒，留一秒余地。
        if (lastMessageAt === null || lastMessageAt >= range.from - 1_000)
          active.push(conversation);
    if (active.length > MAX_CONVERSATIONS)
      throw new ConnectorError("permission-missing", { detail: "message-search" });
    for (const { id, title, kind } of active) {
      try {
        const body = await this.client.read(dws.readConversation(id, range.from, range.to), {
          ...options,
          timeoutMs: CONVERSATION_TIMEOUT_MS,
        });
        const messages: RemoteMessage[] = [];
        for (const raw of completeList(body, "messages")) {
          const message = toMessage(raw, { id, title, kind }, self);
          messages.push(await this.complete(message, mentions, options));
        }
        yield { messages, gaps: [] };
      } catch (error) {
        if (!(error instanceof DwsFailure) || error.kind !== "forbidden") throw error;
        yield { messages: [], gaps: [{ conversationId: id, reason: "no-access" }] };
      }
    }
  }

  /** 平台没有随消息给出、又决定要不要提醒和自动回复的两件事，另外查一次。 */
  private async complete(
    message: RemoteMessage,
    mentions: Mentions,
    options: RunOptions,
  ): Promise<RemoteMessage> {
    const { sender, mine } = message;
    const group = message.conversationKind === "group";
    // “@ 我的消息”里也有 @所有人 的，分不出来的就不用它判断。
    if (group && message.mentionedDirectly === undefined && !message.mentionsAll) {
      message.mentionedDirectly = await mentions.includes(message.id);
      message.mentionsMe ||= message.mentionedDirectly === true;
    }
    const toMe = !group || message.mentionedDirectly === true;
    const recent = message.sentAt > this.client.now() - RECENT_MS;
    if (sender.kind === "unknown" && sender.id && !mine && toMe && recent)
      if (await this.people.includes(sender.id, options)) sender.kind = "user";
    return message;
  }
}

/**
 * +chat-messages 一类命令自己翻页，complete 且没有 failures 才算读全。partial 只表示有消息没解密，
 * 那些会标成加密消息，不算没读全。
 */
export function completeList(body: JsonObject, key: string): unknown[] {
  const failures = body.failures;
  if (body.complete !== true || (Array.isArray(failures) && failures.length > 0))
    throw new ConnectorError("platform-failed");
  return requireList(body, key);
}

/** 平台没说一条消息 @ 了谁时，用“这段时间 @ 我的消息”来判断；一次收取最多查一遍。 */
class Mentions {
  private ids: Promise<ReadonlySet<string> | null> | null = null;

  constructor(
    private readonly client: DwsClient,
    private readonly range: MessageRange,
    private readonly options: RunOptions,
  ) {}

  /** 没有权益、查不了时为 undefined。 */
  async includes(messageId: string): Promise<boolean | undefined> {
    this.ids ??= this.load();
    return (await this.ids)?.has(messageId);
  }

  private async load(): Promise<ReadonlySet<string> | null> {
    const ids = new Set<string>();
    try {
      for await (const result of readAll(
        this.client,
        (cursor) => dws.listMentions(this.range.from, this.range.to, cursor),
        this.options,
      ))
        for (const group of requireList(result, "conversationMessagesList"))
          for (const message of requireList(requireObject(group), "messages")) {
            const raw = isObject(message) ? message : {};
            const id = optionalText(raw, "openMessageId") ?? optionalText(raw, "messageId");
            if (id) ids.add(id);
          }
    } catch (error) {
      // 和整体搜索用的是同一项权益；没有它时只能靠消息自带的字段。
      if (!(error instanceof DwsFailure) || error.kind !== "unentitled") throw error;
      return null;
    }
    return ids;
  }
}
