import type { InboxCategory, InboxIssue, InboxTodo } from "@mcode/shared";
import { type InboxDb, statement } from "./database.js";
import type { InboxHooks } from "./hooks.js";
import { findItem, type ItemRow, scopeOf } from "./itemStore.js";
import { listMessages, type MessageRow } from "./messageStore.js";
import { normalizeForSearch } from "./searchText.js";
import { readSettings } from "./settingsStore.js";

/** 一次最多给整理和起草看这么多条，再早的界面上仍然能翻到。 */
const MAX_CONTEXT_MESSAGES = 200;

/**
 * 内容变了之后重新安排整理。没有指定模型或已经处理完的不整理；没有模型时原来的一句话已经
 * 说不准了，去掉它，界面改用原话。
 */
export function requestTriage(
  db: InboxDb,
  itemId: string,
  hooks: Pick<InboxHooks, "itemChanged">,
  now: number,
): void {
  const item = findItem(db, itemId);
  if (!item) return;
  const hasModel = readSettings(db).model !== null;
  if (hasModel && (item.status === "open" || item.status === "snoozed")) {
    setTriage(db, itemId, "waiting", null);
    hooks.itemChanged(db, itemId, now);
    return;
  }
  if (item.triage === "waiting" || !hasModel) setTriage(db, itemId, "skipped", null);
  if (!hasModel)
    statement(db, "UPDATE items SET summary = NULL, summary_search = '' WHERE id = ?").run(itemId);
}

export type TriageOutcome =
  | {
      triage: "done";
      category: InboxCategory;
      summary: string;
      todos: InboxTodo[];
      /** 起草前要查公司资料的问题；不需要时为 null。 */
      question: string | null;
    }
  | { triage: "failed"; issue: InboxIssue }
  /** 到了每日上限，任务留着以后再做。 */
  | { triage: "skipped"; issue: InboxIssue | null };

/**
 * 写回整理结果。revision 是读上下文时的 content_revision；期间内容又变了就返回 false，
 * 什么都不写，这时任务已经重新排好。用户改过的分类不覆盖。
 */
export function saveTriage(
  db: InboxDb,
  target: { itemId: string; revision: number },
  outcome: TriageOutcome,
  now: number,
): boolean {
  const item = findItem(db, target.itemId);
  if (!item || item.content_revision !== target.revision) return false;
  setTriage(db, item.id, outcome.triage, outcome.triage === "done" ? null : outcome.issue);
  if (outcome.triage !== "done") return true;
  statement(
    db,
    `UPDATE items SET category = CASE category_edited WHEN 1 THEN category ELSE :category END,
      summary = :summary, summary_search = :summarySearch, todos = :todos, question = :question,
      updated_at = :now
    WHERE id = :id`,
  ).run({
    id: item.id,
    category: outcome.category,
    summary: outcome.summary,
    summarySearch: normalizeForSearch(outcome.summary),
    todos: JSON.stringify(outcome.todos),
    question: outcome.question,
    now,
  });
  return true;
}

export interface ItemContext {
  item: ItemRow;
  /** 从早到晚：事项之前的最多 20 条，加上事项里的和本人说过的。撤回的正文是空的。 */
  messages: MessageRow[];
}

/** 整理和起草看到的内容，只有这一个会话、这一个话题里的。 */
export function readItemContext(
  db: InboxDb,
  itemId: string,
  options: { before: number },
): ItemContext | null {
  const item = findItem(db, itemId);
  if (!item) return null;
  const messages = listMessages(db, scopeOf(db, item), {
    before: null,
    limit: MAX_CONTEXT_MESSAGES,
  });
  const first = messages.findIndex((message) => message.id === item.first_message_id);
  return { item, messages: messages.slice(Math.max(first - options.before, 0)) };
}

function setTriage(
  db: InboxDb,
  itemId: string,
  triage: ItemRow["triage"],
  issue: InboxIssue | null,
): void {
  statement(db, "UPDATE items SET triage = ?, triage_issue = ? WHERE id = ?").run(
    triage,
    issue && JSON.stringify(issue),
    itemId,
  );
}
