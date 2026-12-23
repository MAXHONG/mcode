import type { ConnectorMessaging } from "#src/connectors/messages.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { findConversation } from "./conversationStore.js";
import type { InboxDatabase, InboxDb } from "./database.js";
import { beginDraft, findDraft } from "./draftStore.js";
import type { JobFailure, JobHandler, JobResult } from "./jobQueue.js";
import { enqueue } from "./jobStore.js";
import { effectiveStatus, findItem } from "./itemStore.js";
import { type ItemContext, readItemContext, saveTriage, type TriageOutcome } from "./itemTriage.js";
import type { JsonReader } from "./jsonColumns.js";
import { isKnownAgent } from "./knownAgents.js";
import { type ModelClient, shrinkToFit } from "./modelClient.js";
import { readConversationFacts, toTodos } from "./promptFacts.js";
import { type PromptConversation, triageMessages } from "./prompts.js";
import { triageReplySchema } from "./replySchemas.js";
import { readSettings } from "./settingsStore.js";
import { oneLine, planTokens, takeRecent, tokensOf, toLines, Transcript } from "./transcript.js";

const EARLIER_MESSAGES = 20;
const TOKENS = { input: 16_000, output: 4_000 };
const TIMEOUT_MS = 2 * 60_000;
const MAX_MESSAGE_CHARS = 3_000;
const MAX_SUMMARY_CHARS = 120;
const MAX_QUESTION_CHARS = 200;
/** 间隔越来越长，全部用完大约要半天。 */
const MAX_ATTEMPTS = 8;

interface TriageDependencies {
  database: InboxDatabase;
  model: ModelClient;
  messaging: ConnectorMessaging;
  json: JsonReader;
  logger: ServiceLogger;
}

/** 整理一个事项：分类、一句话、待办、要不要查资料。 */
export class TriageHandler implements JobHandler {
  constructor(private readonly deps: TriageDependencies) {}

  async run(itemId: string, signal: AbortSignal): Promise<JobResult | null> {
    const { database, model } = this.deps;
    const context = await database.read((db) => {
      const found = readItemContext(db, itemId, { before: EARLIER_MESSAGES });
      return found && { ...found, withAgent: isAgentChat(db, found) };
    }, null);
    if (!context) return null;
    const { item } = context;
    const target = { itemId, revision: item.content_revision };
    const pending = item.status === "open" || item.status === "snoozed";
    // 等着整理的这段时间里已经处理完，或对方全撤回了，就没有东西可以发给模型。
    // 智能体的回答不自动交给模型；放在这里判断，排队期间才添加的也挡得住。
    if (!pending || !hasContent(context) || context.withAgent)
      return (db, now) => void saveTriage(db, target, { triage: "skipped", issue: null }, now);

    const conversation = await readConversationFacts(this.deps, item.conversation_id);
    const plan = planTokens(await model.describe("triage"), TOKENS);
    const outcome = await shrinkToFit(plan.input, (room) =>
      this.ask(context, conversation, { room, output: plan.output }, signal),
    );
    return (db, now) => {
      if (saveTriage(db, target, outcome, now)) startDraft(db, itemId, now);
    };
  }

  failed(db: InboxDb, itemId: string, failure: JobFailure, now: number): boolean {
    const item = findItem(db, itemId);
    if (!item) return false;
    const { issue, blocked, attempts } = failure;
    const triage = issue.code === "daily-limit" ? "skipped" : "failed";
    saveTriage(db, { itemId, revision: item.content_revision }, { triage, issue }, now);
    return blocked || attempts < MAX_ATTEMPTS;
  }

  private async ask(
    { item, messages }: ItemContext,
    conversation: PromptConversation,
    tokens: { room: number; output: number },
    signal: AbortSignal,
  ): Promise<TriageOutcome> {
    const lines = toLines(messages, this.deps.json, MAX_MESSAGE_CHARS);
    const first = Math.max(
      messages.findIndex((message) => message.id === item.first_message_id),
      0,
    );
    const current = takeRecent(lines.slice(first), tokens.room, 1);
    const earlier = takeRecent(lines.slice(0, first), tokens.room - tokensOf(current));
    const transcript = new Transcript();
    const reply = await this.deps.model.ask({
      purpose: "triage",
      messages: triageMessages({
        conversation,
        now: Date.now(),
        earlier: transcript.add(earlier),
        current: transcript.add(current),
      }),
      schema: triageReplySchema,
      maxOutputTokens: tokens.output,
      timeoutMs: TIMEOUT_MS,
      signal,
    });
    return {
      triage: "done",
      category: reply.category,
      summary: oneLine(reply.summary, MAX_SUMMARY_CHARS),
      todos: toTodos(reply.todos, transcript),
      question: reply.question && oneLine(reply.question, MAX_QUESTION_CHARS),
    };
  }
}

function hasContent({ item, messages }: ItemContext): boolean {
  return messages.some((row) => row.item_id === item.id && row.recalled === 0 && row.text.trim());
}

/** 和已添加的智能体的单聊。群里它说的话大家都看得到，和别的群消息一样。 */
function isAgentChat(db: InboxDb, { item, messages }: ItemContext): boolean {
  const last = messages.find((row) => row.id === item.last_message_id);
  const direct = findConversation(db, item.conversation_id)?.kind === "direct";
  return direct && last !== undefined && isKnownAgent(db, last);
}

/** 需要回复的自动起草。用户写过的、按用户的要求写的都不覆盖，由他决定要不要重写。 */
function startDraft(db: InboxDb, itemId: string, now: number): void {
  const item = findItem(db, itemId);
  if (!item || item.category !== "reply" || effectiveStatus(item, now) !== "open") return;
  if (!readSettings(db).autoDraft || findDraft(db, itemId)?.instruction) return;
  if (beginDraft(db, item, { instruction: null, automatic: true }, now))
    enqueue(db, { kind: "draft", targetId: itemId }, now);
}
