import { randomUUID } from "node:crypto";
import type { LibraryDate, LibraryPoint } from "@mcode/shared";
import type { LibraryDb } from "./database.js";
import {
  dateOf,
  dateParams,
  departmentKey,
  joinSearchText,
  type DateColumns,
} from "./documentRows.js";
import { normalizeForSearch } from "./searchText.js";

export interface PointRow extends DateColumns {
  id: string;
  document_id: string;
  position: number;
  text: string;
  department: string | null;
  section: string | null;
  anchor: string | null;
  quote: string | null;
  /** 整理时的归一化摘录，用来认出“同一条”；用户手写的要点为 null。 */
  origin_key: string | null;
  edited: number;
}

export type ReadPoint = Pick<
  LibraryPoint,
  "text" | "date" | "department" | "section" | "anchor" | "quote"
>;

type PointInput = { text: string; date: LibraryDate | null; department: string | null };

/** 两次整理摘录的长短可能不同；短的一方至少占这个比例才算同一条，避免一整段盖住其中一句。 */
const SAME_QUOTE_RATIO = 0.6;
/** 章节改了名时，只有这么长的摘录才足以单独认出同一条；“无异常”这类短句到处都有。 */
const DISTINCT_QUOTE_CHARS = 10;

export function toPoint(row: PointRow): LibraryPoint {
  return {
    id: row.id,
    documentId: row.document_id,
    text: row.text,
    date: dateOf(row),
    department: row.department,
    section: row.section,
    anchor: row.anchor,
    quote: row.quote,
    edited: row.edited === 1,
  };
}

/** 整理出的要点按原文顺序，用户手写的排在最后。 */
export function listPoints(db: LibraryDb, documentId: string): LibraryPoint[] {
  const rows = db
    .prepare(
      "SELECT * FROM points WHERE document_id = ? ORDER BY origin_key IS NULL, position, rowid",
    )
    .all(documentId) as unknown as PointRow[];
  return rows.map(toPoint);
}

export function getPoint(db: LibraryDb, documentId: string, pointId: string): PointRow | null {
  const row = db
    .prepare("SELECT * FROM points WHERE id = ? AND document_id = ?")
    .get(pointId, documentId);
  return (row as PointRow | undefined) ?? null;
}

export function addPoint(db: LibraryDb, documentId: string, input: PointInput): void {
  const last = db
    .prepare("SELECT MAX(position) AS position FROM points WHERE document_id = ?")
    .get(documentId) as { position: number | null };
  insertPoint(db, documentId, {
    ...input,
    id: randomUUID(),
    position: (last.position ?? -1) + 1,
    section: null,
    anchor: null,
    quote: null,
    originKey: null,
    edited: true,
  });
}

export function updatePoint(db: LibraryDb, row: PointRow, input: PointInput): void {
  db.prepare(
    `UPDATE points SET text = :text, date_from = :date_from, date_to = :date_to,
      date_text = :date_text, department = :department, department_key = :department_key,
      search_text = :search_text, edited = 1
    WHERE id = :id`,
  ).run({
    id: row.id,
    text: input.text,
    ...dateParams(input.date),
    department: input.department,
    department_key: departmentKey(input.department),
    search_text: joinSearchText([input.text, row.section, input.department]),
  });
}

/** 删除整理出的要点要留下记录，否则下一次整理又会出现。 */
export function removePoint(db: LibraryDb, row: PointRow): void {
  db.prepare("DELETE FROM points WHERE id = ?").run(row.id);
  if (row.origin_key)
    db.prepare(
      "INSERT INTO removed_points (document_id, origin_key, section) VALUES (?, ?, ?)",
    ).run(row.document_id, row.origin_key, row.section);
}

/**
 * 写入新整理的要点。用户改过的保留；改过或删除过的那一条不再重复出现。
 * 摘录相同的旧要点沿用原来的 id，界面上正在编辑的要点不会因为重新整理而失效。
 */
export function replaceReadPoints(
  db: LibraryDb,
  documentId: string,
  points: readonly ReadPoint[],
): number {
  const fresh = points.map((point, position) => ({
    ...point,
    position,
    originKey: normalizeForSearch(point.quote ?? point.text),
  }));
  const handled = db
    .prepare(
      `SELECT origin_key, section FROM points
        WHERE document_id = :id AND edited = 1 AND origin_key IS NOT NULL
      UNION ALL SELECT origin_key, section FROM removed_points WHERE document_id = :id`,
    )
    .all({ id: documentId }) as Array<{ origin_key: string; section: string | null }>;
  // 每条记录只抵消一条：同样的话可能在多个章节各出现一次，用户只删了其中一条。
  for (const mark of handled) {
    const match = findSamePoint(fresh, mark.origin_key, mark.section);
    if (match) fresh.splice(fresh.indexOf(match), 1);
  }

  const previousIds = new Map<string, string[]>();
  const previous = db
    .prepare(
      "SELECT id, origin_key, section FROM points WHERE document_id = ? AND edited = 0 ORDER BY position",
    )
    .all(documentId) as Array<{ id: string; origin_key: string; section: string | null }>;
  for (const row of previous) {
    const key = identityKey(row.origin_key, row.section);
    previousIds.set(key, [...(previousIds.get(key) ?? []), row.id]);
  }
  db.prepare("DELETE FROM points WHERE document_id = ? AND edited = 0").run(documentId);
  for (const point of fresh) {
    const reused = previousIds.get(identityKey(point.originKey, point.section))?.shift();
    insertPoint(db, documentId, { ...point, id: reused ?? randomUUID(), edited: false });
  }
  return fresh.length;
}

function identityKey(originKey: string, section: string | null): string {
  return `${section ?? ""}\n${originKey}`;
}

function findSamePoint<T extends { originKey: string; section: string | null }>(
  points: readonly T[],
  originKey: string,
  section: string | null,
): T | undefined {
  const isExact = (point: T) => point.originKey === originKey;
  const nearby = points.filter((point) => point.section === section);
  return (
    nearby.find(isExact) ??
    nearby.find((point) => isSameQuote(point.originKey, originKey)) ??
    (originKey.length >= DISTINCT_QUOTE_CHARS ? points.find(isExact) : undefined)
  );
}

function isSameQuote(a: string, b: string): boolean {
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.length >= long.length * SAME_QUOTE_RATIO && long.includes(short);
}

function insertPoint(
  db: LibraryDb,
  documentId: string,
  point: ReadPoint & { id: string; position: number; originKey: string | null; edited: boolean },
): void {
  db.prepare(
    `INSERT INTO points (id, document_id, position, text, date_from, date_to, date_text, department,
      department_key, section, anchor, quote, origin_key, edited, search_text)
    VALUES (:id, :document_id, :position, :text, :date_from, :date_to, :date_text, :department,
      :department_key, :section, :anchor, :quote, :origin_key, :edited, :search_text)`,
  ).run({
    id: point.id,
    document_id: documentId,
    position: point.position,
    text: point.text,
    ...dateParams(point.date),
    department: point.department,
    department_key: departmentKey(point.department),
    section: point.section,
    anchor: point.anchor,
    quote: point.quote,
    origin_key: point.originKey,
    edited: point.edited ? 1 : 0,
    search_text: joinSearchText([point.text, point.section, point.department]),
  });
}
