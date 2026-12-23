import { setTimeout as delay } from "node:timers/promises";
import { InboxError } from "@mcode/shared";
import type { ConnectorMessaging } from "#src/connectors/messages.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { estimateTokens } from "#src/private-model/index.js";
import { readProgress } from "./accountState.js";
import { type ConversationRow, findConversation } from "./conversationStore.js";
import type { InboxDatabase, InboxDb } from "./database.js";
import {
  type DigestPart,
  describePart,
  joinParts,
  mergePart,
  splitLines,
  toPart,
  trimPart,
} from "./digestParts.js";
import { type DigestTarget, findDigest, finishDigest, startDigest } from "./digestStore.js";
import { failureFields } from "./failure.js";
import type { JobFailure, JobHandler, JobResult } from "./jobQueue.js";
import type { JsonReader } from "./jsonColumns.js";
import { listRange, type MessageRow } from "./messageStore.js";
import { ContentTooLong, type ModelClient, TRANSIENT_ISSUES } from "./modelClient.js";
import { readConversationFacts } from "./promptFacts.js";
import { digestMessages, mergeMessages, type PromptConversation } from "./prompts.js";
import { retentionStart } from "./receiving.js";
import type { RemoteMessages } from "./remoteMessages.js";
import { digestReplySchema, mergeReplySchema } from "./replySchemas.js";
import { readSettings } from "./settingsStore.js";
import {
  planTokens,
  type TokenPlan,
  toLines,
  Transcript,
  type TranscriptLine,
} from "./transcript.js";

const TOKENS = { input: 30_000, output: 8_000 };
const TIMEOUT_MS = 5 * 60_000;
const MAX_MESSAGE_CHARS = 1_000;
const MAX_CHUNKS = 10;
/** 一块写不出来时对半再试，最多这么多层。 */
const MAX_SPLITS = 3;
/** 分了很多块时，中间一次网络问题不用全部重来。 */
const RETRY_PAUSES_MS = [5_000, 30_000] as const;
/** 收取有几分钟的间隔，差这么一点不算没有读全。 */
const COMPLETE_SLACK_MS = 10 * 60_000;
const MAX_ATTEMPTS = { daily: 8, manual: 3 } as const;
/** 模型一直用不了时，更早的每日摘要不再补。 */
const DAILY_KEPT_MS = 2 * 24 * 60 * 60_000;

interface DigestDependencies {
  database: InboxDatabase;
  model: ModelClient;
  messaging: ConnectorMessaging;
  remote: Pick<RemoteMessages, "loadRange">;
  json: JsonReader;
  logger: ServiceLogger;
}

interface DigestWork {
  digest: DigestTarget;
  conversation: PromptConversation;
  tokens: TokenPlan;
  signal: AbortSignal;
}

/** 给一段对话写摘要。每一条都对应真实的消息；没有全部看过的要告诉用户。 */
export class DigestHandler implements JobHandler {
  constructor(private readonly deps: DigestDependencies) {}

  async run(digestId: string, signal: AbortSignal): Promise<JobResult | null> {
    const { database, model, json } = this.deps;
    const digest = await database.write((db) => startDigest(db, digestId), null);
    if (!digest) return null;
    const { rows, complete } = await this.readMessages(digest, signal);
    const lines = toLines(rows.filter(isReadable), json, MAX_MESSAGE_CHARS);
    if (lines.length === 0) return ready(digest, EMPTY, !complete);

    const conversation = await readConversationFacts(this.deps, digest.conversation_id);
    const tokens = planTokens(await model.describe("digest"), TOKENS);
    const limit = await database.read((db) => readSettings(db).dailyRequestLimit, 0);
    // 一份摘要不能用掉一整天的次数。
    const maxChunks = Math.min(MAX_CHUNKS, Math.floor(limit / 2));
    const { chunks, dropped } = splitLines(lines, tokens.input, maxChunks);
    const { parts, lost } = await this.writeChunks(
      { digest, conversation, tokens, signal },
      chunks,
    );
    const whole = joinParts(parts);
    const { part, cut } = trimPart(
      parts.length > 1 ? await this.merge(whole, tokens, signal) : whole,
    );
    return ready(digest, part, !complete || dropped || lost || cut);
  }

  failed(db: InboxDb, digestId: string, failure: JobFailure, now: number): boolean {
    const digest = findDigest(db, digestId);
    if (!digest) return false;
    const { issue, blocked, attempts } = failure;
    const waited = digest.kind === "manual";
    const again = blocked
      ? !waited && now - digest.to_at < DAILY_KEPT_MS
      : attempts < MAX_ATTEMPTS[digest.kind];
    // 用户在等的那一份，马上再试时仍然显示正在写。
    if (!waited || !again) finishDigest(db, digestId, { status: "failed", issue });
    return again;
  }

  /** 每日摘要只用已经收到的；用户选的时间段可能早于开始收取，到平台补。 */
  private async readMessages(
    digest: DigestTarget,
    signal: AbortSignal,
  ): Promise<{ rows: MessageRow[]; complete: boolean }> {
    const { database, logger, remote } = this.deps;
    const range = { from: digest.from_at, to: digest.to_at };
    const known = await database.read((db) => {
      const conversation = findConversation(db, digest.conversation_id);
      return conversation && { conversation, ...coverageOf(db, conversation, digest) };
    }, null);
    if (!known) throw new InboxError("not-found");
    const { conversation, expired, missingUntil } = known;
    let complete = missingUntil === null;
    let problem: unknown;
    if (missingUntil !== null && digest.kind === "manual")
      try {
        complete = await remote.loadRange(
          conversation,
          { from: range.from, to: missingUntil },
          signal,
        );
      } catch (error) {
        signal.throwIfAborted();
        problem = error;
        logger.warn(undefined, "inbox history unavailable", {
          digest: digest.id,
          ...failureFields(error),
        });
      }
    const rows = await database.read((db) => listRange(db, digest.conversation_id, range), []);
    // 本机一条都没有时，“没有消息”是错的，要说明为什么读不到。
    if (problem !== undefined && rows.length === 0) throw problem;
    const encrypted = rows.some((row) => row.kind === "encrypted");
    return { rows, complete: complete && !expired && !encrypted && !conversation.unreadable };
  }

  private async writeChunks(
    work: DigestWork,
    chunks: readonly TranscriptLine[][],
  ): Promise<{ parts: DigestPart[]; lost: boolean }> {
    const total = chunks.length;
    const parts: DigestPart[] = [];
    let lost = false;
    for (const [index, chunk] of chunks.entries()) {
      const part = total > 1 ? { index: index + 1, total } : null;
      const written = await this.writeChunk(work, chunk, part, 0);
      parts.push(...written.parts);
      lost ||= written.lost;
    }
    if (parts.length === 0) throw new InboxError("invalid-output");
    return { parts, lost };
  }

  private async writeChunk(
    work: DigestWork,
    lines: readonly TranscriptLine[],
    part: { index: number; total: number } | null,
    splits: number,
  ): Promise<{ parts: DigestPart[]; lost: boolean }> {
    const { digest, conversation, tokens, signal } = work;
    try {
      const transcript = new Transcript();
      const messages = digestMessages({
        conversation,
        now: Date.now(),
        range: { from: digest.from_at, to: digest.to_at },
        part,
        talk: transcript.add(lines),
      });
      const ask = () =>
        this.deps.model.ask({
          purpose: "digest",
          messages,
          schema: digestReplySchema,
          maxOutputTokens: tokens.output,
          timeoutMs: TIMEOUT_MS,
          signal,
        });
      const reply = await (part ? retryTransient(ask, signal) : ask());
      return { parts: [toPart(reply, transcript)], lost: false };
    } catch (error) {
      const tooMuch =
        error instanceof ContentTooLong ||
        (error instanceof InboxError && error.code === "invalid-output");
      if (!tooMuch) throw error;
      if (splits === MAX_SPLITS || lines.length === 1) return { parts: [], lost: true };
      const middle = Math.ceil(lines.length / 2);
      const earlier = await this.writeChunk(work, lines.slice(0, middle), part, splits + 1);
      const later = await this.writeChunk(work, lines.slice(middle), part, splits + 1);
      return { parts: [...earlier.parts, ...later.parts], lost: earlier.lost || later.lost };
    }
  }

  /** 合不成时各部分依次列出来也能看，不把已经写好的作废。 */
  private async merge(
    whole: DigestPart,
    tokens: TokenPlan,
    signal: AbortSignal,
  ): Promise<DigestPart> {
    const partial = describePart(whole);
    if (whole.points.length === 0 || estimateTokens(partial) > tokens.input) return whole;
    try {
      const reply = await this.deps.model.ask({
        purpose: "digest",
        messages: mergeMessages(partial),
        schema: mergeReplySchema,
        maxOutputTokens: tokens.output,
        timeoutMs: TIMEOUT_MS,
        signal,
      });
      const merged = mergePart(whole, reply);
      return merged.points.length > 0 ? merged : whole;
    } catch (error) {
      signal.throwIfAborted();
      this.deps.logger.warn(undefined, "inbox digest not merged", failureFields(error));
      return whole;
    }
  }
}

const EMPTY: DigestPart = { points: [], todos: [], messageCount: 0 };

function ready({ id }: DigestTarget, part: DigestPart, incomplete: boolean): JobResult {
  return (db) => void finishDigest(db, id, { status: "ready", ...part, incomplete });
}

const isReadable = (row: MessageRow): boolean =>
  row.recalled === 0 && row.kind !== "system" && row.kind !== "encrypted";

/**
 * 这段时间里本机缺了哪些。missingUntil 之前的可能不全，null 表示都收到了；
 * expired 表示有一部分已经过了保留期，补不回来。
 */
function coverageOf(
  db: InboxDb,
  { id, account_id: accountId }: ConversationRow,
  { from_at: from, to_at: to, created_at: createdAt, kind }: DigestTarget,
): { missingUntil: number | null; expired: boolean } {
  const keptSince = retentionStart(readSettings(db), createdAt);
  const expired = from < keptSince - COMPLETE_SLACK_MS;
  const receivedUntil = readProgress(db, accountId)?.completeUntil ?? 0;
  if (receivedUntil < Math.min(to, createdAt) - COMPLETE_SLACK_MS)
    return { missingUntil: to, expired };
  const { skipped } = db
    .prepare(
      `SELECT MAX(to_at) AS skipped FROM skipped_ranges
      WHERE account_id = ? AND from_at < ? AND to_at > ?`,
    )
    .get(accountId, to, from) as { skipped: number | null };
  if (skipped !== null) return { missingUntil: Math.min(skipped, to), expired };
  if (kind === "daily") return { missingUntil: null, expired };
  // 收到的第一条之前，不知道是没有人说话，还是那时还没有开始收取。
  const { first } = db
    .prepare(
      "SELECT MIN(sent_at) AS first FROM messages WHERE conversation_id = ? AND from_history = 0",
    )
    .get(id) as { first: number | null };
  const missing = first === null || first > from;
  return { missingUntil: missing ? Math.min(first ?? to, to) : null, expired };
}

async function retryTransient<T>(ask: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (const pause of RETRY_PAUSES_MS)
    try {
      return await ask();
    } catch (error) {
      if (!(error instanceof InboxError && TRANSIENT_ISSUES.has(error.code))) throw error;
      await delay(pause, undefined, { signal });
    }
  return ask();
}
