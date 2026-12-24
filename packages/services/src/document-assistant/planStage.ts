import {
  type AssistantAnswerReading,
  type AssistantMessage,
  LibraryError,
  type McodeWorkspaceModelMessage,
} from "@mcode/shared";
import type { EditingAccount } from "#src/connectors/editing.js";
import type { AssistantDb } from "./database.js";
import type { Unopened } from "./documentAccess.js";
import type { OpenDocument } from "./documentBook.js";
import { GRANT_BUTTON, ungrantedText } from "./documentProblem.js";
import { unreadReasonOf } from "./documentReading.js";
import { type DocumentRow, forgetReading, listDocuments } from "./documentStore.js";
import { guidesFor } from "./guides/index.js";
import { ledgerText, standingText } from "./ledgerText.js";
import { listChanges } from "./ledgerStore.js";
import { type ResultRoom, runToolLoop } from "./modelLoop.js";
import { planBody, planNotices, postCard, rewrittenDocuments, toNewItems } from "./planCard.js";
import {
  acceptedOf,
  type CardBody,
  cardBody,
  type CardRow,
  lastCard,
  listItems,
  type StoredTodo,
  voidOpenPlan,
} from "./planStore.js";
import {
  GRANT_DECLINED,
  GRANT_GIVEN,
  KEEP_TALKING,
  NOT_CHANGED_YET,
  PLAN_PROMPT,
  planTurn,
  READING_GRANT_DECLINED,
  READING_GRANT_GIVEN,
  REPLAN,
  WAITING_FOR_GRANT,
  WAITING_FOR_READING,
} from "./prompts.js";
import { grantBody, isGrantHeld, ReadingGrantNeeded, type ReadingWait } from "./readingGrant.js";
import { notOpened, nothingRead } from "./readingRecord.js";
import { CommentGrantNeeded, numberText } from "./readingTools.js";
import { clipText } from "./resultText.js";
import { restingState } from "./standingPlan.js";
import { settleSteps } from "./stepSettler.js";
import type { TaskSession } from "./taskSession.js";
import { isDocumentIssue } from "./taskStop.js";
import { listTasks, type TaskRow } from "./taskStore.js";
import { addMessage, earlierWords, hasNewWords, takeNewWords } from "./threadStore.js";
import { inputOf, Toolbox } from "./toolbox.js";
import { ToolInputError } from "./toolInput.js";
import { PLAN_TOOLS, type ToolName } from "./toolSchemas.js";
import { suggestUndo } from "./undoSuggestion.js";
import { readWhole } from "./wholeReading.js";

const MAX_EARLIER = 20;
const MAX_EARLIER_CHARS = 2_000;
/** 什么都没有改，却说改好了。 */
const CLAIMS_DONE =
  /(?:已经?|全部|都)(?:帮你|为你|给你|替你)?(?:改好|填好|写好|删掉|更新好|回复好|处理完|修改完|填写完|全部完成)/u;

type Addable = Extract<CardBody, { kind: "question" }>["addable"];

type Outcome =
  | { kind: "answer"; text: string; undo?: AssistantMessage["undo"] }
  | { kind: "question"; text: string; addable: Addable }
  | { kind: "grant"; document: OpenDocument; reading: ReadingWait | null }
  | { kind: "plan"; note: string; todos: StoredTodo[] };

/**
 * 读和列计划，直到回答完、问一个问题，或交出计划。这里没有一处会写平台，也不动原来的计划：用户可能只是问一句，
 * 同意了新的计划才换掉。
 */
export async function runPlanStage(session: TaskSession): Promise<void> {
  const { taskId, memory } = session;
  await settleSteps(session, { mayResend: false });
  memory.book.forget();
  const held = await session.parts.editing.accounts();
  // 还没做的会被新计划换掉，不占上限。
  const done = await session.read((db) => {
    const rows = listDocuments(db, taskId);
    memory.record.begin((document, grant) =>
      rows.some((row) => row.number === document && isGrantHeld(held, row, grant)),
    );
    return listChanges(db, taskId).filter(({ state }) => state !== "ready");
  });
  const toolbox = new Toolbox(session, {
    allowed: null,
    already: { places: done.length, documents: new Set(done.map(({ document }) => document)) },
  });
  const unopened = await toolbox.access.openNamed();
  const documents = await openedDocuments(session, toolbox);
  const { conversation } = memory;
  const isAgain = conversation.length > 0;
  const turn = await session.save((db, task) => {
    if (!isAgain) {
      conversation.push({ role: "system", content: PLAN_PROMPT }, ...history(db, task));
      // 重启过，或中间换过进程：这一个 AI 什么都还没有看过。
      forgetReading(db, taskId);
    }
    return {
      ledger: ledgerText(db, taskId) || earlierLedger(db, task),
      standing: standingText(db, taskId),
      event: eventOf(db, task),
      words: takeNewWords(db, taskId),
    };
  });
  if (turn.words.length > 0) memory.notes.clear();
  const guides = guidesFor(
    documents.map(({ online, kind }) => ({ connector: online?.account.connector ?? null, kind })),
  );
  conversation.push({
    role: "user",
    content: planTurn({ documents, unopened, guides, isAgain, now: Date.now(), ...turn }),
  });

  let isReminded = false;
  /** 这一轮里没有列成的计划。 */
  let failed: ToolName[] = [];
  for (;;) {
    const outcome = await runToolLoop<Outcome>(session, conversation, {
      tools: PLAN_TOOLS,
      thinking: "middle",
      beforeRound: async (messages) => {
        failed = [];
        const words = await session.read((db) => hasNewWords(db, taskId));
        if (!words) return;
        const said = await session.save((db) => takeNewWords(db, taskId));
        memory.notes.clear();
        messages.push({ role: "user", content: `用户又说：\n${said.join("\n\n")}` });
      },
      onResponse: async () => {
        memory.record.answered();
        await session.saveReading();
      },
      run: async (name, input, room) => {
        // 说明是和计划一起写的，它说到的事可能正好没有列成。
        if (name === "submit_plan" && failed.length > 0)
          throw new ToolInputError(
            `还没有交给用户：同一轮里有 ${failed.length} 项没有列成（${failed.join("、")}）。改好再列，或者把说明改成不提它，再交一次。`,
          );
        try {
          return await runTool(session, toolbox, name, input, room);
        } catch (error) {
          if (name.startsWith("plan_")) failed.push(name);
          throw error;
        }
      },
      onText: async (text) => {
        if (toolbox.planner.entries.length > 0 && text) {
          const problem = await staleComments(toolbox);
          if (problem) return { again: problem };
          return { end: { kind: "plan", note: text, todos: [] } };
        }
        if (text && (isReminded || !CLAIMS_DONE.test(text)))
          return { end: { kind: "answer", text } };
        if (isReminded) throw new LibraryError("model-failed");
        isReminded = true;
        return { again: text ? NOT_CHANGED_YET : "请直接回答用户，或者把计划交给用户。" };
      },
    });
    const accounts = await session.parts.editing.accounts();
    if (await finish(session, toolbox, outcome, { accounts, unopened })) return;
  }
}

async function runTool(
  session: TaskSession,
  toolbox: Toolbox,
  name: ToolName,
  input: unknown,
  { maxChars, wholeTokens }: ResultRoom,
): Promise<{ text: string; end?: Outcome }> {
  if (name === "ask_user") {
    const { question, documents = [] } = inputOf(name, input);
    const addable = await toolbox.access.addable(documents);
    return { text: "已经问了，等用户回答。", end: { kind: "question", text: question, addable } };
  }
  if (name === "suggest_undo") {
    const wanted = inputOf(name, input);
    const undo = await suggestUndo(session, toolbox, wanted);
    return { text: "已经给了按钮，等用户点。", end: { kind: "answer", text: wanted.say, undo } };
  }
  if (name === "submit_plan") {
    const { note, drop, todos } = inputOf(name, input);
    toolbox.comments.drop(drop ?? []);
    if (toolbox.planner.entries.length === 0)
      return { text: "还没有列任何一项。先用 plan_ 开头的工具列出来；没有要改的就直接回答用户。" };
    await toolbox.comments.refresh();
    const known = toolbox.reader.knownGuides();
    return {
      text: "已经交给用户，等用户点“开始”。",
      end: {
        kind: "plan",
        note,
        todos: (todos ?? []).map(({ text, guide }) => ({
          text,
          guide: guide && known.has(guide) ? guide : null,
        })),
      },
    };
  }
  try {
    const text =
      name === "read_whole"
        ? await readWhole(session, toolbox, inputOf(name, input), wholeTokens)
        : await toolbox.run(name, input, maxChars);
    return { text };
  } catch (error) {
    if (error instanceof CommentGrantNeeded)
      return {
        text: WAITING_FOR_GRANT,
        end: { kind: "grant", document: error.document, reading: null },
      };
    if (!(error instanceof ReadingGrantNeeded)) throw error;
    const { document } = error;
    const reading = await readingWait(session, toolbox, error);
    if (!reading) throw new ToolInputError(ungrantedText(numberText(document), GRANT_BUTTON));
    return { text: WAITING_FOR_READING, end: { kind: "grant", document, reading } };
  }
}

/**
 * 点名的几篇都要先授权才停下来请用户授权，否则为 null：别的照常读，这一篇写明没有读。刚刚说了不授权的也不再问。
 */
function readingWait(
  session: TaskSession,
  { reading: { ungranted } }: Toolbox,
  { document, grant }: ReadingGrantNeeded,
): Promise<ReadingWait | null> {
  const { account } = document.online!;
  return session.read((db) => {
    const last = lastCard(db, session.taskId);
    if (last?.state === "decided" && acceptedOf(last).length === 0 && isForReading(last))
      return null;
    const targets = listDocuments(db, session.taskId).filter(({ role }) => role === "target");
    const isOwn = (row: DocumentRow) =>
      row.connector === account.connector && row.account_id === account.accountId;
    // 同一类文档要的是同一项。
    const locked = targets.filter(
      (row) => ungranted.has(row.number) || (isOwn(row) && row.kind === document.kind),
    );
    if (locked.length < targets.length) return null;
    const documents = locked.filter(isOwn).map(({ number }) => number);
    const grants = documents.flatMap((number) => ungranted.get(number) ?? []);
    return { documents, grants: [...new Set([grant, ...grants])] };
  });
}

const isForReading = (card: CardRow): boolean => {
  const body = cardBody(card);
  return body?.kind === "grant" && body.documents !== undefined;
};

/** 模型不用 submit_plan、直接说话来交计划时，评论也要重新读过。变了的返回说给模型听的话。 */
async function staleComments({ comments }: Toolbox): Promise<string | null> {
  try {
    await comments.refresh();
    return null;
  } catch (error) {
    if (error instanceof ToolInputError) return error.message;
    throw error;
  }
}

/** 把结果交给用户。用户正好又说了话时不交，返回 false，按新的话接着做。 */
function finish(
  session: TaskSession,
  toolbox: Toolbox,
  outcome: Outcome,
  { accounts, unopened }: { accounts: readonly EditingAccount[]; unopened: readonly Unopened[] },
): Promise<boolean> {
  const { taskId, memory } = session;
  const { attached } = toolbox.reader;
  return session.save((db, task) => {
    if (hasNewWords(db, taskId)) return false;
    const now = Date.now();
    switch (outcome.kind) {
      case "answer":
        addMessage(
          db,
          {
            threadId: task.thread_id,
            taskId,
            role: "assistant",
            text: outcome.text,
            rowsId: attached.rowsId,
            guides: [...attached.guides],
            undo: outcome.undo ?? null,
            reading: answerReading(db, session, unopened),
          },
          now,
        );
        session.leave(
          db,
          task,
          { state: restingState(db, taskId), talking: 0, finished_at: now },
          now,
        );
        return true;
      case "question":
        postCard(
          db,
          taskId,
          { kind: "question", text: outcome.text, addable: outcome.addable },
          [],
          now,
        );
        break;
      case "grant":
        postCard(db, taskId, grantBody(outcome, accounts), [], now);
        break;
      case "plan": {
        const { planner, comments } = toolbox;
        const drafts = planner.entries.flatMap((entry) => entry.drafts);
        const items = toNewItems(
          planner.entries,
          rewrittenDocuments(db, taskId, drafts, memory.book),
        );
        const { documents } = memory.book;
        const listed = comments.cardComments();
        const body = planBody(
          {
            note: outcome.note,
            items,
            comments: listed,
            notices: planNotices(db, task, items, documents, planner, accounts),
          },
          documents,
          memory.book,
        );
        const todos: StoredTodo[] = [
          ...[...planner.cannotSort].map((document) => ({ cannotSort: document })),
          ...outcome.todos,
        ];
        const unhandled = listed
          .filter(({ skipped, why }) => skipped !== null || why !== null)
          .map(({ document, text, author, quote, skipped, why }) => ({
            document,
            text,
            author,
            quote,
            skipped,
            why,
          }));
        voidOpenPlan(db, taskId);
        postCard(db, taskId, body, items, now, { todos, unhandled });
        break;
      }
    }
    session.leave(db, task, { state: "waiting" }, now);
    return true;
  });
}

/** 回答的时候，AI 看着的是哪几篇的哪些内容。用户点名的一篇都没有读、没有打开时也写出来，别的只写读过的。 */
function answerReading(
  db: AssistantDb,
  { taskId, memory }: TaskSession,
  unopened: readonly Unopened[],
): AssistantAnswerReading[] {
  const read = memory.record.coverage(memory.conversation);
  const missing = unopened.map(({ reason, title }) => ({
    document: null,
    title,
    coverage: notOpened(reason === "too-many" ? "not-read" : unreadReasonOf(reason)),
  }));
  if (read.size === 0) return missing;
  const opened = listDocuments(db, taskId).flatMap((row) => {
    const coverage = read.get(row.number);
    if (!coverage && row.role === "source") return [];
    const { number: document, title, kind, remote_id: remoteId } = row;
    const isOnline = remoteId !== null;
    return [{ document, title, coverage: coverage ?? nothingRead({ kind, isOnline }) }];
  });
  return [...opened, ...missing];
}

/** 任务里打开过的几篇。之后又打不开的不算，模型去读时会知道。 */
async function openedDocuments(session: TaskSession, toolbox: Toolbox): Promise<OpenDocument[]> {
  const numbers = await session.read((db) =>
    listDocuments(db, session.taskId).map(({ number }) => number),
  );
  const documents: OpenDocument[] = [];
  for (const number of numbers) {
    try {
      documents.push(await toolbox.access.get(number));
    } catch (error) {
      if (!isDocumentIssue(error)) throw error;
    }
  }
  return documents;
}

/** 不是因为用户说了话才轮到模型时，告诉它是怎么回事。 */
function eventOf(db: AssistantDb, { id: taskId, talking }: TaskRow): string | null {
  const last = lastCard(db, taskId);
  if (last?.kind === "grant" && last.state === "decided") {
    const isGiven = acceptedOf(last).length > 0;
    if (isForReading(last)) return isGiven ? READING_GRANT_GIVEN : READING_GRANT_DECLINED;
    return isGiven ? GRANT_GIVEN : GRANT_DECLINED;
  }
  if (talking === 1) return KEEP_TALKING;
  return listItems(db, taskId).length > 0 ? REPLAN : null;
}

/** 新的一句话常接着上一次的结果说，例如“把没做成的再做一次”。 */
function earlierLedger(db: AssistantDb, task: TaskRow): string {
  const previous = listTasks(db, task.thread_id).filter(({ id }) => id !== task.id);
  const last = previous.at(-1);
  return last ? ledgerText(db, last.id) : "";
}

function history(db: AssistantDb, task: TaskRow): McodeWorkspaceModelMessage[] {
  return earlierWords(db, task.thread_id)
    .slice(-MAX_EARLIER)
    .map(({ role, text }) => ({ role, content: clipText(text, MAX_EARLIER_CHARS) }));
}
