import { ConnectorError } from "@mcode/shared";
import { isObject, optionalText, requireList, requireObject } from "../shape.js";
import { type DwsClient, resultOf, type RunOptions } from "./client.js";
import { dws } from "./commands.js";
import { mentionedIds, mentionsEveryone, type SelfIds } from "./messageShape.js";
import { DwsFailure } from "./report.js";

const MENTION_LOOKBACK_MS = 30 * 24 * 60 * 60_000;

/**
 * 本人在消息里的编号（openDingTalkId），登录结果里没有它。
 *
 * 先按本人的 userId 搜通讯录，只认 userId 完全相同的那一条；dws 自己筛选“本人管理的群”时也是这样取的。
 * 公司没有放行通讯录时，从最近 @ 本人的消息里推断：每一条都 @ 了的那一个编号就是本人。
 * 两条路都走不通就返回 null。认不出本人不能当成“都不是本人发的”，否则会提醒、甚至自动回复自己。
 */
export async function findOwnOpenId(
  client: DwsClient,
  userId: string,
  now: number,
  options: RunOptions,
): Promise<string | null> {
  try {
    const { result } = await client.read(dws.findPerson(userId), options);
    const people = Array.isArray(result) ? result.filter(isObject) : [];
    const ids = new Set(
      people
        .filter((person) => optionalText(person, "userId") === userId)
        .map((person) => optionalText(person, "openDingTalkId"))
        .filter((id) => id !== null),
    );
    const [only] = ids;
    if (only && ids.size === 1) return only;
  } catch (error) {
    if (!isRefusal(error)) throw error;
  }
  return inferFromMentions(client, now, options);
}

async function inferFromMentions(
  client: DwsClient,
  now: number,
  options: RunOptions,
): Promise<string | null> {
  let candidates: string[] | null = null;
  try {
    const body = await client.read(dws.listMentions(now - MENTION_LOOKBACK_MS, now, null), options);
    for (const group of requireList(resultOf(body), "conversationMessagesList")) {
      for (const message of requireList(requireObject(group), "messages")) {
        const raw = requireObject(message);
        const mentioned = mentionedIds(raw);
        // @所有人 的消息也会列进来，里面的编号不一定是本人。
        if (mentionsEveryone(raw) || mentioned.length === 0) continue;
        candidates = (candidates ?? mentioned).filter((id) => mentioned.includes(id));
      }
    }
  } catch (error) {
    if (!isRefusal(error)) throw error;
  }
  return candidates?.length === 1 ? (candidates[0] ?? null) : null;
}

/** 没有权限、没有权益才换别的办法；断网和限流要如实报出去。 */
function isRefusal(error: unknown): boolean {
  return error instanceof DwsFailure && ["forbidden", "unentitled", "final"].includes(error.kind);
}

/** 一个会话里只查一次；没查到时下次再试。 */
export class SelfIdentity {
  private known: Promise<SelfIds> | null = null;

  constructor(
    private readonly client: DwsClient,
    private readonly entry: { userId: string; openId: string | null },
    private readonly now: () => number,
  ) {}

  ids(options: RunOptions): Promise<SelfIds> {
    this.known ??= this.resolve(options).catch((error: unknown) => {
      this.known = null;
      throw error;
    });
    return this.known;
  }

  private async resolve(options: RunOptions): Promise<SelfIds> {
    const { userId } = this.entry;
    const openId =
      this.entry.openId ?? (await findOwnOpenId(this.client, userId, this.now(), options));
    if (!openId) throw new ConnectorError("permission-missing", { detail: "own-identity" });
    return new Set([userId, openId]);
  }
}
