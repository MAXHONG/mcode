import type { AssistantDocument, EditableKind } from "@mcode/shared";
import type { EditStep } from "#src/connectors/editingData.js";
import { type AssistantDb, statement } from "./database.js";
import { updateRow } from "./jsonColumns.js";

/**
 * saved 存好了；none 这一类存不了，不用问；failed 没存成，等用户决定；waived 用户同意只靠原值退回；
 * forbidden 只能查看，这一篇不改。还没有存过时为 null。
 */
export type VersionState = "saved" | "none" | "failed" | "waived" | "forbidden";

export interface DocumentRow {
  task_id: string;
  number: number;
  connector: string | null;
  account_id: string | null;
  remote_id: string | null;
  remote_type: string | null;
  url: string | null;
  kind: EditableKind;
  title: string;
  library_id: string | null;
  role: AssistantDocument["role"];
  /** 这四列是从平台取回来多少，用来判断计划会不会漏；给用户看的“读了多少”在 reading。 */
  read_count: number;
  total_count: number | null;
  complete: number;
  unread: number;
  version_state: VersionState | null;
  version_id: string | null;
  version_at: number | null;
  restorable: number;
  /** 整篇退回：approved 用户勾了、还没退；tried 已经试过。 */
  restore: "approved" | "tried" | null;
  /** 勾整篇退回的时候，已经知道别人后来改的会（或可能会）一起退掉。 */
  others_agreed: number;
  /** 回复、标成已解决要哪一项授权；不能处理评论的为 null。 */
  comment_grant: EditStep["grant"] | null;
  /** 处理评论时读到过的评论 id，JSON 数组；没有处理评论时为 null。 */
  comment_ids: string | null;
  /** AI 看过多少，AssistantCoverage，JSON；还没有看过时为 null。 */
  reading: string | null;
}

/** 能整篇退回到动手之前存下的那个版本。 */
export const canRestore = (row: DocumentRow): boolean =>
  row.version_state === "saved" && row.restorable === 1 && row.version_id !== null;

export type NewDocument = Pick<
  DocumentRow,
  | "connector"
  | "account_id"
  | "remote_id"
  | "remote_type"
  | "url"
  | "kind"
  | "title"
  | "library_id"
  | "role"
  | "comment_grant"
>;

/** 用户点名的一篇。libraryId 和 url 至少有一个；document 是打开以后的编号。 */
export interface NamedDocument {
  position: number;
  url: string | null;
  library_id: string | null;
  connector: string | null;
  account_id: string | null;
  document: number | null;
}

export function listDocuments(db: AssistantDb, taskId: string): DocumentRow[] {
  return statement(db, "SELECT * FROM task_documents WHERE task_id = ? ORDER BY number").all(
    taskId,
  ) as unknown as DocumentRow[];
}

export function insertDocument(
  db: AssistantDb,
  taskId: string,
  number: number,
  document: NewDocument,
): void {
  statement(
    db,
    `INSERT INTO task_documents (task_id, number, connector, account_id, remote_id, remote_type,
      url, kind, title, library_id, role, comment_grant)
    VALUES (:task_id, :number, :connector, :account_id, :remote_id, :remote_type,
      :url, :kind, :title, :library_id, :role, :comment_grant)`,
  ).run({ task_id: taskId, number, ...document });
}

export function updateDocument(
  db: AssistantDb,
  taskId: string,
  number: number,
  columns: Partial<Omit<DocumentRow, "task_id" | "number">>,
): void {
  updateRow<DocumentRow>(db, "task_documents", { task_id: taskId, number }, columns);
}

export function forgetReading(db: AssistantDb, taskId: string): void {
  statement(db, "UPDATE task_documents SET reading = NULL WHERE task_id = ?").run(taskId);
}

/** 重新出计划：没存成版本、不让改的，动手之前再试一次。这时这一篇还一处都没有改过。 */
export function retryVersions(db: AssistantDb, taskId: string): void {
  statement(
    db,
    `UPDATE task_documents SET version_state = NULL
    WHERE task_id = ? AND version_state IN ('failed', 'forbidden')`,
  ).run(taskId);
}

export function listNamed(db: AssistantDb, taskId: string): NamedDocument[] {
  return statement(
    db,
    `SELECT position, url, library_id, connector, account_id, document FROM named_documents
    WHERE task_id = ? ORDER BY position`,
  ).all(taskId) as unknown as NamedDocument[];
}

export function addNamed(
  db: AssistantDb,
  taskId: string,
  documents: ReadonlyArray<Omit<NamedDocument, "position" | "document">>,
): void {
  const known = listNamed(db, taskId);
  let position = known.length;
  for (const document of documents) {
    const repeated = known.some(({ url, library_id: libraryId }) =>
      document.library_id ? libraryId === document.library_id : url === document.url,
    );
    if (repeated) continue;
    statement(
      db,
      `INSERT INTO named_documents (task_id, position, url, library_id, connector, account_id)
      VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(
      taskId,
      position,
      document.url,
      document.library_id,
      document.connector,
      document.account_id,
    );
    position += 1;
  }
}

export function noteNamedOpened(
  db: AssistantDb,
  taskId: string,
  position: number,
  document: number,
): void {
  statement(db, "UPDATE named_documents SET document = ? WHERE task_id = ? AND position = ?").run(
    document,
    taskId,
    position,
  );
}

/** 自己写过之后，原来读到的那一处现在在哪里、摘要是什么。文字块的 gridId 为空字符串。 */
export interface PlaceMark {
  gridId: string;
  id: string;
  mark: string;
}

export function latestMark(
  db: AssistantDb,
  taskId: string,
  document: number,
  seen: PlaceMark,
): PlaceMark {
  const row = statement(
    db,
    `SELECT now_id AS id, now_mark AS mark FROM marks
    WHERE task_id = ? AND document = ? AND grid_id = ? AND ref_id = ? AND seen = ?`,
  ).get(taskId, document, seen.gridId, seen.id, seen.mark) as
    | { id: string; mark: string }
    | undefined;
  return row ? { gridId: seen.gridId, ...row } : seen;
}

/** 以前指向 before 的也一起改：同一处写过两次时，最早读到的摘要要能对应到最新的。 */
export function noteWritten(
  db: AssistantDb,
  taskId: string,
  document: number,
  before: PlaceMark,
  now: { id: string; mark: string },
): void {
  statement(
    db,
    `UPDATE marks SET now_id = :id, now_mark = :mark WHERE task_id = :taskId
      AND document = :document AND grid_id = :gridId AND now_id = :beforeId AND now_mark = :before`,
  ).run({
    ...now,
    taskId,
    document,
    gridId: before.gridId,
    beforeId: before.id,
    before: before.mark,
  });
  statement(
    db,
    `INSERT INTO marks (task_id, document, grid_id, ref_id, seen, now_id, now_mark)
    VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET now_id = excluded.now_id,
      now_mark = excluded.now_mark`,
  ).run(taskId, document, before.gridId, before.id, before.mark, now.id, now.mark);
}
