import {
  INBOX_LIMITS,
  type InboxIssue,
  type LibraryCitation,
  libraryErrorCode,
} from "@mcode/shared";
import type { ConnectorMessaging } from "#src/connectors/messages.js";
import type { LibraryLookup, LibraryLookupResult } from "#src/library-answers/contract.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { untilAborted } from "./abort.js";
import type { InboxDatabase, InboxDb } from "./database.js";
import { findDraft, finishDraft, resumeDraft } from "./draftStore.js";
import type { JobFailure, JobHandler, JobResult } from "./jobQueue.js";
import { findItem, type ItemRow } from "./itemStore.js";
import { readItemContext } from "./itemTriage.js";
import { CITATIONS, type JsonReader } from "./jsonColumns.js";
import type { MessageRow } from "./messageStore.js";
import { type ModelClient, shrinkToFit } from "./modelClient.js";
import { readConversationFacts } from "./promptFacts.js";
import { draftMessages } from "./prompts.js";
import type { RemoteMessages } from "./remoteMessages.js";
import { draftReplySchema } from "./replySchemas.js";
import { clip } from "./searchText.js";
import { readSettings } from "./settingsStore.js";
import { oneLine, planTokens, takeRecent, toLines, Transcript } from "./transcript.js";

const EARLIER_MESSAGES = 20;
const TOKENS = { input: 24_000, output: 4_000 };
const TIMEOUT_MS = 2 * 60_000;
const MAX_MESSAGE_CHARS = 4_000;
const MAX_LIBRARY_CHARS = 6_000;
const MAX_OWN_MESSAGES = 12;
const MAX_OWN_CHARS = 200;
/** 有人在等草稿，马上再试两次还不行就告诉他。 */
const MAX_ATTEMPTS = 3;
/** findBlanks 认得的最长一处；再长的会被当成普通文字，用户没有填也能发出去。 */
const MAX_BLANK_CHARS = 40;
/** 用户要求改写时问题没有变，不用再等一次。只在内存里。 */
const LOOKUP_KEPT_MS = 10 * 60_000;
const MAX_LOOKUPS_KEPT = 50;

const reply = draftReplySchema.refine(({ text }) => text.length <= INBOX_LIMITS.maxSendChars, {
  path: ["text"],
});

interface DraftContext {
  item: ItemRow;
  messages: MessageRow[];
  ownWords: string[];
  useLibrary: boolean;
}

interface DraftingDependencies {
  database: InboxDatabase;
  model: ModelClient;
  messaging: ConnectorMessaging;
  remote: Pick<RemoteMessages, "check">;
  lookup: LibraryLookup | null;
  json: JsonReader;
  logger: ServiceLogger;
}

/** 起草回复。只写进草稿，发不发由用户决定。 */
export class DraftHandler implements JobHandler {
  private readonly lookups = new Map<string, { result: LibraryLookupResult; at: number }>();

  constructor(private readonly deps: DraftingDependencies) {}

  async run(itemId: string, signal: AbortSignal): Promise<JobResult | null> {
    const { database, model, remote, json } = this.deps;
    const draft = await database.write((db) => {
      const item = findItem(db, itemId);
      return item && resumeDraft(db, item, Date.now());
    }, null);
    if (!draft) return null;
    // 对方可能刚撤回或改了；顺便补上更早的对话，好看出本人平时怎么说话。
    await untilAborted(remote.check(itemId), signal);
    const context = await database.read((db) => readDraftContext(db, itemId), null);
    if (!context) return null;
    const { item, ownWords } = context;
    const conversation = await readConversationFacts(this.deps, item.conversation_id);
    const library = await this.lookUp(context, signal);
    const lines = toLines(context.messages, json, MAX_MESSAGE_CHARS);
    // 按要求改写时带上原来那一份，它参考过的资料也一起带过来；重新写的不看原来的。
    const previous = draft.instruction === null ? "" : draft.text;
    const earlier = previous ? json.read(CITATIONS, draft.citations, draft.id) : [];
    const plan = planTokens(await model.describe("draft"), TOKENS);
    const written = await shrinkToFit(plan.input, (room) =>
      model.ask({
        purpose: "draft",
        messages: draftMessages({
          conversation,
          now: Date.now(),
          talk: new Transcript().add(takeRecent(lines, room, 1)),
          ownWords: ownWords.map((text) => `- ${text}`).join("\n"),
          library: library.found && clip(library.found.text, MAX_LIBRARY_CHARS),
          libraryMissing: library.wanted && !library.found,
          instruction: draft.instruction,
          previous,
        }),
        schema: reply,
        maxOutputTokens: plan.output,
        timeoutMs: TIMEOUT_MS,
        signal,
      }),
    );
    const found = library.found?.citations ?? [];
    return (db, now) =>
      void finishDraft(
        db,
        { draftId: draft.id, revision: draft.revision },
        {
          status: "ready",
          text: shortenBlanks(removeMarks(written.text, found)),
          citations: mergeCitations(found, earlier),
          basedOnMessageId: item.last_message_id,
          issue: library.issue,
        },
        now,
      );
  }

  failed(db: InboxDb, itemId: string, failure: JobFailure, now: number): boolean {
    const draft = findDraft(db, itemId);
    if (!draft || draft.status === "ready") return false;
    const { issue, blocked, attempts } = failure;
    const again = blocked || attempts < MAX_ATTEMPTS;
    // 马上再试的仍然显示正在起草。
    if (blocked || !again)
      finishDraft(
        db,
        { draftId: draft.id, revision: draft.revision },
        { status: "failed", issue },
        now,
      );
    return again;
  }

  /** 查不了或没有查到时照常起草，只是涉及资料的地方要留空。 */
  private async lookUp(
    { item, useLibrary }: DraftContext,
    signal: AbortSignal,
  ): Promise<{ wanted: boolean; found: LibraryLookupResult | null; issue: InboxIssue | null }> {
    const { lookup, logger } = this.deps;
    const { question } = item;
    if (!lookup || !useLibrary || !question) return { wanted: false, found: null, issue: null };
    const kept = this.lookups.get(question);
    if (kept && Math.abs(Date.now() - kept.at) < LOOKUP_KEPT_MS)
      return { wanted: true, found: kept.result, issue: null };
    try {
      const result = await untilAborted(lookup.lookup({ question, signal }), signal);
      if (result.empty) return { wanted: true, found: null, issue: null };
      this.keep(question, result);
      return { wanted: true, found: result, issue: null };
    } catch (error) {
      signal.throwIfAborted();
      const code = libraryErrorCode(error) ?? "internal";
      logger.warn(undefined, "inbox library lookup failed", { item: item.id, code });
      // 资料库没有指定模型是用户的选择，不当作出了问题。
      const issue: InboxIssue | null =
        code === "model-not-selected" ? null : { code: "library-unavailable" };
      return { wanted: true, found: null, issue };
    }
  }

  private keep(question: string, result: LibraryLookupResult): void {
    this.lookups.delete(question);
    this.lookups.set(question, { result, at: Date.now() });
    const [oldest] = this.lookups.keys();
    if (this.lookups.size > MAX_LOOKUPS_KEPT) this.lookups.delete(oldest!);
  }
}

function readDraftContext(db: InboxDb, itemId: string): DraftContext | null {
  const context = readItemContext(db, itemId, { before: EARLIER_MESSAGES });
  if (!context) return null;
  const rows = db
    .prepare(
      `SELECT text FROM messages WHERE conversation_id = ? AND mine = 1 AND recalled = 0
        AND kind = 'text' AND text <> '' AND sent_here IS NOT 'auto-reply'
      ORDER BY sent_at DESC, rowid DESC LIMIT ${MAX_OWN_MESSAGES}`,
    )
    .all(context.item.conversation_id) as Array<{ text: string }>;
  return {
    ...context,
    ownWords: rows.map((row) => oneLine(row.text, MAX_OWN_CHARS)).toReversed(),
    useLibrary: readSettings(db).useLibrary,
  };
}

/** 圆括号不算：正文里分条写时常用（1）（2）。 */
const CITATION_MARK = /\s?[[［【]\s?(\d{1,2}(?:\s?[,，、]\s?\d{1,2})*)\s?[\]］】]/gu;

/** 出处列在草稿下面，正文里不留编号。 */
function removeMarks(text: string, citations: readonly LibraryCitation[]): string {
  const known = new Set(citations.map((citation) => citation.index));
  return text.replace(CITATION_MARK, (whole: string, numbers: string) =>
    numbers.split(/[,，、]/u).every((mark) => known.has(Number(mark))) ? "" : whole,
  );
}

/**
 * 给模型看过的资料全部列出来，不问它用了哪几条：它可能漏报，消息里的话也能诱导它不说。
 * 摘录是公司资料的原文，界面用不到，不存进草稿，也就不会随草稿发到手机。
 */
function mergeCitations(
  found: readonly LibraryCitation[],
  earlier: readonly LibraryCitation[],
): LibraryCitation[] {
  const merged = new Map<string, LibraryCitation>();
  for (const citation of [...found, ...earlier]) {
    const place = JSON.stringify([citation.documentId, citation.section]);
    if (!merged.has(place)) merged.set(place, citation);
  }
  return [...merged.values()].map((citation, position) => ({
    ...citation,
    index: position + 1,
    quote: null,
    anchor: null,
  }));
}

function shortenBlanks(text: string): string {
  return text
    .replace(
      /【([^【】]*)】/gu,
      (_whole, inner: string) => `【${oneLine(inner, MAX_BLANK_CHARS)}】`,
    )
    .trim();
}
