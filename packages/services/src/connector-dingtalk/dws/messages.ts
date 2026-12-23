import { ConnectorError } from "@mcode/shared";
import type { ConnectorSecrets, ConnectorSessionContext } from "../../connectors/driver.js";
import { delay as wait } from "../../connectors/driverKit.js";
import type { ConnectorMessages, RemoteMessage } from "../../connectors/messages.js";
import type { DingtalkDriverOptions } from "../contract.js";
import {
  agreedToSend,
  MESSAGES_GRANT,
  type MessagesEntry,
  readMessagesEntry,
  SEND_GRANT,
} from "../credentials.js";
import { optionalText, requireList, requireObject } from "../shape.js";
import { createAgents } from "./agents.js";
import { DwsClient, resultOf } from "./client.js";
import { dws, MESSAGES_PER_PAGE } from "./commands.js";
import { Conversations } from "./conversations.js";
import { type MessageHome, toMessage } from "./messageShape.js";
import { MessagePolling } from "./polling.js";
import { DwsFailure } from "./report.js";
import { SelfIdentity } from "./self.js";
import { confirmSent, sendText, targetOf } from "./sending.js";
import { MessageWatch } from "./watching.js";

const LOGOUT_TIMEOUT_MS = 8_000;
const MAX_LOOKUP = 50;
const MAX_BATCH = 200;
const SAME_SECOND_ALLOWANCE = 20;

/** 一次登录对应的全部部件；重新登录后会话整个换新，不在中途替换。 */
interface Connection {
  signedInAt: number;
  client: DwsClient;
  conversations: Conversations;
  self: SelfIdentity;
  polling: MessagePolling;
  watch: MessageWatch;
  agents: NonNullable<ConnectorMessages["agents"]>;
}

export interface MessagesSession {
  readonly messages: ConnectorMessages;
  /** 撤销 dws 的登录；没有登录过返回 false。 */
  logOut(): Promise<boolean>;
  close(): Promise<void>;
}

/** 收发消息。没有授权时也能建立，用到时抛 permission-missing。 */
export function openMessages(
  context: ConnectorSessionContext,
  options: DingtalkDriverOptions,
): MessagesSession {
  const delay = options.delay ?? wait;
  let connection: Connection | null = null;

  const connect = (entry: MessagesEntry): Connection => {
    const client = new DwsClient(context, options, entry.profile);
    const conversations = new Conversations(client);
    const self = new SelfIdentity(client, entry, context.now);
    return {
      signedInAt: entry.signedInAt,
      client,
      conversations,
      self,
      polling: new MessagePolling(client, conversations, self),
      watch: new MessageWatch(client, delay),
      agents: createAgents(client, delay),
    };
  };

  const current = async (): Promise<Connection> => {
    const secrets = await context.secrets.read();
    const entry = readMessagesEntry(secrets);
    if (!entry) throw expired(secrets);
    connection ??= connect(entry);
    return connection;
  };

  /** 收和发用的是同一次登录，一起失效；用户同意过发送这件事留着，重新登录后不用再选。 */
  const expired = (secrets: ConnectorSecrets): ConnectorError => {
    const lost = agreedToSend(secrets) ? [MESSAGES_GRANT, SEND_GRANT] : [MESSAGES_GRANT];
    context.reportGrants(lost.map((id) => ({ id, state: "expired" })));
    return new ConnectorError("permission-missing", { detail: MESSAGES_GRANT });
  };

  /** 登录确实失效：只作废消息，文档照常用。 */
  const settle = async (error: unknown): Promise<unknown> => {
    if (!(error instanceof DwsFailure) || error.kind !== "unauthorized") return error;
    const secrets = await context.secrets.update((secrets) => {
      // 别的进程可能刚刚重新登录过，新的不能删。
      if (readMessagesEntry(secrets)?.signedInAt !== connection?.signedInAt) return secrets;
      const { [MESSAGES_GRANT]: _expired, ...rest } = secrets;
      return rest;
    });
    return expired(secrets);
  };

  const withConnection = async <T>(task: (connection: Connection) => Promise<T>): Promise<T> => {
    try {
      return await task(await current());
    } catch (error) {
      throw await settle(error);
    }
  };

  async function* stream<T>(
    source: (connection: Connection) => AsyncIterable<T>,
  ): AsyncGenerator<T> {
    try {
      yield* source(await current());
    } catch (error) {
      throw await settle(error);
    }
  }

  const messages: ConnectorMessages = {
    listConversations: (signal) =>
      stream(async function* ({ conversations }) {
        for await (const batch of conversations.list({ signal, priority: "background" }))
          for (let start = 0; start < batch.length; start += MAX_BATCH)
            yield batch.slice(start, start + MAX_BATCH).map(({ conversation }) => conversation);
      }),
    poll: (range, signal) => stream(({ polling }) => polling.poll(range, signal)),
    history: (input, signal) =>
      withConnection(async ({ client, conversations, self }) => {
        const options = { signal, priority: "interactive" } as const;
        const ids = await self.ids(options);
        const home = await conversations.find(input.conversationId, options);
        const { before, limit, threadId } = input;
        // 平台只能按秒查，和 before 同一秒的会占掉名额，多要几条。
        const size = Math.min(limit + SAME_SECOND_ALLOWANCE, MESSAGES_PER_PAGE);
        const body = await client.read(
          threadId === null
            ? dws.readBefore(home.id, before, size)
            : dws.readThreadBefore(home.id, threadId, before, size),
          options,
        );
        return requireList(body, threadId === null ? "messages" : "replies")
          .map((raw) => toMessage(raw, home, ids))
          .filter((message) => message.sentAt < before)
          .sort((a, b) => a.sentAt - b.sentAt)
          .slice(-limit);
      }),
    refresh: (refs, signal) =>
      withConnection(async ({ client, conversations, self }) => {
        if (refs.length === 0) return [];
        if (refs.length > MAX_LOOKUP) throw new ConnectorError("invalid-request");
        const options = { signal, priority: "interactive" } as const;
        const ids = await self.ids(options);
        const homes = new Map<string, MessageHome>();
        for (const { conversationId, messageId } of refs)
          homes.set(messageId, await conversations.find(conversationId, options));
        const body = await client.read(dws.getMessages([...homes.keys()]), options);
        const found: RemoteMessage[] = [];
        for (const raw of requireList(resultOf(body), "messages").map(requireObject)) {
          const home = homes.get(optionalText(raw, "openMessageId") ?? "");
          if (home) found.push(toMessage(raw, home, ids));
        }
        return found.map((message) => ({ messageId: message.id, recalled: false, message }));
      }),
    watch: (handlers, signal) => withConnection(({ watch }) => watch.run(handlers, signal)),
    send: (input, signal) =>
      withConnection(({ client }) =>
        sendText(
          client,
          targetOf(input),
          { text: input.text, key: input.idempotencyKey },
          signal,
          delay,
        ),
      ),
    confirmSend: (receipt, signal) =>
      withConnection(({ client }) => confirmSent(client, receipt, signal)),
    agents: {
      search: (query, signal) => withConnection(({ agents }) => agents.search(query, signal)),
      ask: (input, signal) => withConnection(({ agents }) => agents.ask(input, signal)),
      replies: (input, signal) => withConnection(({ agents }) => agents.replies(input, signal)),
    },
  };

  return {
    messages,
    async logOut() {
      const entry = readMessagesEntry(await context.secrets.read());
      if (!entry) return false;
      return new DwsClient(context, options, entry.profile).finish(dws.logOut(), LOGOUT_TIMEOUT_MS);
    },
    close: async () => connection?.watch.close(),
  };
}
