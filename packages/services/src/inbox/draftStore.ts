import { randomUUID } from "node:crypto";
import {
  INBOX_LIMITS,
  type InboxDraft,
  type InboxDraftEdit,
  InboxError,
  type InboxIssue,
  type LibraryCitation,
} from "@mcode/shared";
import type { InboxDb } from "./database.js";
import type { ItemRow } from "./itemStore.js";
import { CITATIONS, ISSUE, type JsonReader } from "./jsonColumns.js";

export interface DraftRow {
  id: string;
  item_id: string;
  /** 每次保存、重写都加一；对不上的写入一律作废。 */
  revision: number;
  text: string;
  written_by: InboxDraft["writtenBy"];
  /** writing 时 text 仍是重写之前的那份。 */
  status: InboxDraft["status"];
  issue: string | null;
  citations: string;
  based_on_message_id: string;
  /** 用户用一句话提的要求；自动起草时为 null。 */
  instruction: string | null;
  updated_at: number;
}

export function findDraft(db: InboxDb, itemId: string): DraftRow | null {
  const row = db.prepare("SELECT * FROM drafts WHERE item_id = ?").get(itemId);
  return (row as DraftRow | undefined) ?? null;
}

/** 用户保存自己改的文字。正在重写时也能保存：重写的结果会因为版本对不上而作废。 */
export function saveDraft(
  db: InboxDb,
  item: ItemRow,
  edit: Extract<InboxDraftEdit, { kind: "save" }>,
  now: number,
): void {
  if (edit.text.length > INBOX_LIMITS.maxSendChars) throw new InboxError("text-too-long");
  const draft = findDraft(db, item.id);
  if (!draft && edit.draftId === null) {
    insertDraft(db, item, { text: edit.text, writtenBy: "user", status: "ready" }, now);
    return;
  }
  if (!draft || draft.id !== edit.draftId || draft.revision !== edit.revision)
    throw new InboxError("draft-changed");
  if (draft.text === edit.text && draft.status === "ready") return;
  // 清空就是从头写起，之前参考的资料不再算；改几个字的仍然列着。
  const citations = edit.text.trim() ? draft.citations : "[]";
  db.prepare(
    `UPDATE drafts SET revision = revision + 1, text = ?, written_by = 'user', status = 'ready',
      issue = NULL, citations = ?, updated_at = ? WHERE id = ?`,
  ).run(edit.text, citations, now, draft.id);
}

export function discardDraft(db: InboxDb, itemId: string, draftId: string): void {
  const removed = db
    .prepare("DELETE FROM drafts WHERE item_id = ? AND id = ?")
    .run(itemId, draftId);
  if (removed.changes === 0) throw new InboxError("draft-changed");
  db.prepare("DELETE FROM jobs WHERE kind = 'draft' AND target_id = ?").run(itemId);
}

/** 发出去之后删掉；发送期间又改过的留着。 */
export function deleteSentDraft(db: InboxDb, draftId: string, sentText: string): void {
  db.prepare("DELETE FROM drafts WHERE id = ? AND text = ?").run(draftId, sentText);
}

/**
 * 标为正在起草，返回要写的这一版。automatic 表示不是用户点的：用户写过或改过的不覆盖，返回 null。
 * 和排队放在同一个事务里。
 */
export function beginDraft(
  db: InboxDb,
  item: ItemRow,
  request: { instruction: string | null; automatic: boolean },
  now: number,
): DraftRow | null {
  const draft = findDraft(db, item.id);
  if (draft && request.automatic && draft.written_by === "user") return null;
  if (!draft) insertDraft(db, item, { text: "", writtenBy: "ai", status: "writing" }, now);
  db.prepare(
    `UPDATE drafts SET revision = revision + 1, status = 'writing', issue = NULL, instruction = ?,
      updated_at = ? WHERE item_id = ?`,
  ).run(request.instruction, now, item.id);
  return findDraft(db, item.id)!;
}

/**
 * 开始写排队的这一份，返回要写的那一版。上次没写成的重新标为正在起草；已经不用写了返回 null：
 * 用户自己改过，或排队之后事项已经处理完了。
 */
export function resumeDraft(db: InboxDb, item: ItemRow, now: number): DraftRow | null {
  const draft = findDraft(db, item.id);
  if (!draft || draft.status === "ready") return null;
  const pending = item.status === "open" || item.status === "snoozed";
  if (!pending && item.updated_at >= draft.updated_at) {
    abandonDraft(db, draft);
    return null;
  }
  if (draft.status === "writing") return draft;
  return beginDraft(db, item, { instruction: draft.instruction, automatic: false }, now);
}

/** 不写了：以前有文字的恢复成那一份，没有的删掉。 */
function abandonDraft(db: InboxDb, draft: DraftRow): void {
  if (draft.text === "") db.prepare("DELETE FROM drafts WHERE id = ?").run(draft.id);
  else db.prepare("UPDATE drafts SET status = 'ready', issue = NULL WHERE id = ?").run(draft.id);
}

export type DraftOutcome =
  | {
      status: "ready";
      text: string;
      citations: LibraryCitation[];
      /** 起草时看到的最后一条对方消息。 */
      basedOnMessageId: string;
      /** 写好了，但有要说明的，例如想查公司资料没有查到。 */
      issue: InboxIssue | null;
    }
  /** 原来的文字还在，用户可以接着用。 */
  | { status: "failed"; issue: InboxIssue };

/** 写回起草结果。期间用户改过、删掉或又要求重写时返回 false，什么都不写。 */
export function finishDraft(
  db: InboxDb,
  target: { draftId: string; revision: number },
  outcome: DraftOutcome,
  now: number,
): boolean {
  const updated =
    outcome.status === "ready"
      ? db
          .prepare(
            `UPDATE drafts SET revision = revision + 1, text = :text, written_by = 'ai',
              status = 'ready', issue = :issue, citations = :citations,
              based_on_message_id = :basedOn, updated_at = :now
            WHERE id = :draftId AND revision = :revision AND status = 'writing'`,
          )
          .run({
            ...target,
            text: outcome.text,
            issue: outcome.issue && JSON.stringify(outcome.issue),
            citations: JSON.stringify(outcome.citations),
            basedOn: outcome.basedOnMessageId,
            now,
          })
      : db
          .prepare(
            `UPDATE drafts SET status = 'failed', issue = :issue, updated_at = :now
            WHERE id = :draftId AND revision = :revision AND status = 'writing'`,
          )
          .run({ ...target, issue: JSON.stringify(outcome.issue), now });
  return updated.changes === 1;
}

function insertDraft(
  db: InboxDb,
  item: ItemRow,
  draft: Pick<InboxDraft, "text" | "writtenBy" | "status">,
  now: number,
): void {
  db.prepare(
    `INSERT INTO drafts (id, item_id, revision, text, written_by, status, based_on_message_id,
      updated_at)
    VALUES (?, ?, 1, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    item.id,
    draft.text,
    draft.writtenBy,
    draft.status,
    item.last_message_id,
    now,
  );
}

export function toDraft(row: DraftRow, item: ItemRow, json: JsonReader): InboxDraft {
  return {
    id: row.id,
    revision: row.revision,
    text: row.text,
    writtenBy: row.written_by,
    status: row.status,
    issue: json.read(ISSUE, row.issue, row.id),
    citations: json.read(CITATIONS, row.citations, row.id),
    outdated: row.based_on_message_id !== item.last_message_id,
    updatedAt: row.updated_at,
  };
}
