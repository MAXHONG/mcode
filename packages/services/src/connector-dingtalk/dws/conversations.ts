import { ConnectorError } from "@mcode/shared";
import type { RemoteConversation, RemoteConversationKind } from "../../connectors/messages.js";
import {
  freshCursor,
  isObject,
  type JsonObject,
  optionalText,
  requireId,
  requireList,
  requireObject,
} from "../shape.js";
import { parseBeijingTime } from "./beijingTime.js";
import { type DwsClient, resultOf, type RunOptions } from "./client.js";
import { type DwsCommand, dws } from "./commands.js";
import type { MessageHome } from "./messageShape.js";

const PAGED_TIMEOUT_MS = 180_000;

/**
 * 一段一段翻完。dws 到了页数上限也会正常退出，只有它说来源已经读完（sourceExhausted）才算完；
 * 中途失败时退出码不为 0，已经输出的部分一律不用。
 */
export async function* readAll(
  client: DwsClient,
  next: (cursor: string | null) => DwsCommand,
  options: RunOptions,
): AsyncGenerator<JsonObject> {
  const seen = new Set<string>();
  let cursor: string | null = null;
  do {
    const body = await client.read(next(cursor), { ...options, timeoutMs: PAGED_TIMEOUT_MS });
    const paging = requireObject(body.paging);
    const result = resultOf(body);
    if (typeof paging.sourceExhausted !== "boolean" || paging.partial === true)
      throw new ConnectorError("platform-changed");
    yield result;
    cursor = paging.sourceExhausted
      ? null
      : freshCursor(cursorOf(result.nextCursor) ?? cursorOf(paging.lastCursor), seen);
  } while (cursor);
}

/** 有的命令用数字，有的用文字。太大的数字在解析时已经换成原文，仍然太大的丢了末几位，不能用。 */
function cursorOf(value: unknown): string | null {
  return Number.isSafeInteger(value) || typeof value === "string"
    ? String(value).trim() || null
    : null;
}

export interface ListedConversation {
  conversation: RemoteConversation;
  /** 平台没给时为 null。 */
  lastMessageAt: number | null;
}

/** 会话列表，顺便记住见过的会话：按编号读消息时，返回里没有会话的名字和类型。 */
export class Conversations {
  private readonly known = new Map<string, MessageHome>();

  constructor(private readonly client: DwsClient) {}

  async *list(options: RunOptions): AsyncGenerator<ListedConversation[]> {
    let unmuted: ReadonlySet<string> | null = null;
    let first = true;
    for await (const result of readAll(
      this.client,
      (cursor) => dws.listConversations(cursor, false),
      options,
    )) {
      const rows = requireList(result, "conversationList").map(requireObject);
      if (first && rows.length > 0 && rows.every((row) => said(row) === undefined))
        throw new ConnectorError("platform-changed");
      first = false;
      // 平台不直接说哪些是免打扰的时候，用“排除免打扰”的列表求差。
      if (!unmuted && rows.some((row) => typeof row.notificationOff !== "boolean"))
        unmuted = await this.listUnmuted(options);
      yield rows.map((row) => {
        const home = this.remember(row);
        const muted = row.notificationOff ?? !unmuted?.has(home.id);
        return {
          conversation: {
            id: home.id,
            title: home.title ?? "",
            kind: home.kind,
            muted: muted === true,
            // 官方没有公开按会话编号打开窗口的链接。
            url: null,
            unreadable: null,
          },
          lastMessageAt: timeOrNull(row.lastMsgCreateAt),
        };
      });
    }
  }

  /**
   * 消息分组所在的会话。平台不保证每一组都说是单聊还是群，没说又没见过的，重新列一遍会话再看。
   */
  async homesOf(rows: readonly JsonObject[], options: RunOptions): Promise<MessageHome[]> {
    const unknown = rows.filter(
      (row) => said(row) === undefined && !this.known.has(requireId(row, "openConversationId")),
    );
    if (unknown.length > 0) {
      this.client.logger.info("dingtalk-conversation-kind-missing", { count: unknown.length });
      for await (const _batch of this.list(options)) continue;
    }
    return rows.map((row) => this.remember(row));
  }

  /** 消息分组和会话列表用同样的字段说明会话。始终不知道是单聊还是群的按群处理：群里的规矩更严。 */
  private remember(row: JsonObject): MessageHome {
    const id = requireId(row, "openConversationId");
    const known = this.known.get(id);
    const home: MessageHome = {
      id,
      title: optionalText(row, "title") ?? known?.title ?? null,
      kind: said(row) ?? known?.kind ?? "group",
    };
    this.known.set(id, home);
    return home;
  }

  /** 没见过的会话重新列一遍；还是没有，说明本人已经不在里面了。 */
  async find(id: string, options: RunOptions): Promise<MessageHome> {
    if (!this.known.has(id)) for await (const _batch of this.list(options)) continue;
    const home = this.known.get(id);
    if (!home) throw new ConnectorError("not-found");
    return home;
  }

  private async listUnmuted(options: RunOptions): Promise<ReadonlySet<string>> {
    const ids = new Set<string>();
    for await (const result of readAll(
      this.client,
      (cursor) => dws.listConversations(cursor, true),
      options,
    ))
      for (const row of requireList(result, "conversationList"))
        if (isObject(row)) ids.add(requireId(row, "openConversationId"));
    return ids;
  }
}

/** 平台说的会话类型；没说时为 undefined，说了却看不懂是接口变了。 */
function said({ singleChat }: JsonObject): RemoteConversationKind | undefined {
  if (singleChat === undefined || singleChat === null) return undefined;
  if (typeof singleChat !== "boolean") throw new ConnectorError("platform-changed");
  return singleChat ? "direct" : "group";
}

function timeOrNull(value: unknown): number | null {
  try {
    return parseBeijingTime(value);
  } catch {
    return null;
  }
}
