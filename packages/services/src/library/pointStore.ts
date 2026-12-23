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
import { charPairs, normalizeForSearch, pairShare } from "./searchText.js";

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
  /** 整理时的归一化要点文字；一句话里写了几件事时，几条要点的摘录相同，靠它区分。 */
  origin_text: string | null;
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
/** 只摘了同一句的一部分时，要点文字还要有这么多相同：一句话写了几件事时，不能认错成另一件。 */
const SAME_TEXT_SHARE = 0.5;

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
    originText: null,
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
      "INSERT INTO removed_points (document_id, origin_key, origin_text, section) VALUES (?, ?, ?, ?)",
    ).run(row.document_id, row.origin_key, row.origin_text ?? "", row.section);
}

interface FreshPoint extends ReadPoint {
  position: number;
  originKey: string;
  originText: string;
}

type Mark = { origin_key: string; origin_text: string | null; section: string | null };

/**
 * 写入新整理的要点。用户改过的保留，只更新它在原文里的位置；改过或删除过的那一条不再重复出现。
 * 旧要点沿用原来的 id，界面上正在编辑的要点不会因为重新整理而失效。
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
    originText: normalizeForSearch(point.text),
  }));
  const current = db
    .prepare(
      "SELECT * FROM points WHERE document_id = ? AND origin_key IS NOT NULL ORDER BY position",
    )
    .all(documentId) as unknown as Array<PointRow & Mark>;
  const removed = db
    .prepare("SELECT * FROM removed_points WHERE document_id = ? ORDER BY id")
    .all(documentId) as unknown as Array<Mark & { id: number }>;
  const matches = matchPoints<Mark>(fresh, [...current, ...removed]);
  const handled = new Set<FreshPoint>();
  const ids = new Map<FreshPoint, string>();
  for (const row of current) {
    const point = matches.get(row);
    if (!point) continue;
    if (row.edited === 0) ids.set(point, row.id);
    else {
      moveEditedPoint(db, row, point);
      handled.add(point);
    }
  }
  for (const mark of removed) {
    const point = matches.get(mark);
    if (!point) continue;
    db.prepare(
      "UPDATE removed_points SET origin_key = ?, origin_text = ?, section = ? WHERE id = ?",
    ).run(point.originKey, point.originText, point.section, mark.id);
    handled.add(point);
  }
  const kept = fresh.filter((point) => !handled.has(point));
  db.prepare("DELETE FROM points WHERE document_id = ? AND edited = 0").run(documentId);
  for (const point of kept)
    insertPoint(db, documentId, { ...point, id: ids.get(point) ?? randomUUID(), edited: false });
  return kept.length;
}

/** 原文前面加了内容后，旧定位符会指到别的段落；文字、日期和部门仍是用户改的。 */
function moveEditedPoint(db: LibraryDb, row: PointRow, point: FreshPoint): void {
  db.prepare(
    `UPDATE points SET position = :position, section = :section, anchor = :anchor, quote = :quote,
      origin_key = :origin_key, origin_text = :origin_text, search_text = :search_text
    WHERE id = :id`,
  ).run({
    id: row.id,
    position: point.position,
    section: point.section,
    anchor: point.anchor,
    quote: point.quote,
    origin_key: point.originKey,
    origin_text: point.originText,
    search_text: joinSearchText([row.text, point.section, row.department]),
  });
}

/**
 * 给每条旧记录找出对应的新要点，每条只配一次：同样的话可能在多个章节各出现一次，用户只删了其中一条。
 * 先配对摘录和文字都没变的，剩下的从最接近的配起；按顺序各取第一条会占走别人的。
 */
function matchPoints<T extends Mark>(
  fresh: readonly FreshPoint[],
  marks: readonly T[],
): Map<T, FreshPoint> {
  const matches = new Map<T, FreshPoint>();
  const taken = new Set<FreshPoint>();
  const take = (mark: T, point: FreshPoint): void => {
    matches.set(mark, point);
    taken.add(point);
  };
  const unchanged = new Map<string, FreshPoint[]>();
  for (const point of fresh) {
    const key = JSON.stringify([point.section, point.originKey, point.originText]);
    unchanged.set(key, [...(unchanged.get(key) ?? []), point]);
  }
  for (const mark of marks) {
    const key = JSON.stringify([mark.section, mark.origin_key, mark.origin_text]);
    const point = unchanged.get(key)?.shift();
    if (point) take(mark, point);
  }
  const rest = fresh.filter((point) => !taken.has(point));
  const candidates = marks
    .filter((mark) => !matches.has(mark))
    .flatMap((mark) => {
      const wanted = charPairs(mark.origin_text ?? "");
      return rest.flatMap((point) => {
        const level = quoteLevel(point, mark);
        if (level === 0) return [];
        return [{ mark, point, score: level + pairShare(wanted, charPairs(point.originText)) }];
      });
    })
    .sort((left, right) => right.score - left.score);
  for (const { mark, point } of candidates)
    if (!matches.has(mark) && !taken.has(point)) take(mark, point);
  return matches;
}

/** 摘录有多像同一条，0 表示不是；文字的接近程度最多加 1，不会越级。 */
function quoteLevel(point: FreshPoint, mark: Mark): number {
  const sameQuote = point.originKey === mark.origin_key;
  if (point.section === mark.section) {
    if (sameQuote) return 5;
    if (isSameQuote(point.originKey, mark.origin_key)) return 3;
    const share = pairShare(charPairs(mark.origin_text ?? ""), charPairs(point.originText));
    return share >= SAME_TEXT_SHARE && overlaps(point.originKey, mark.origin_key) ? 1 : 0;
  }
  return sameQuote && mark.origin_key.length >= DISTINCT_QUOTE_CHARS ? 1 : 0;
}

function isSameQuote(a: string, b: string): boolean {
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.length >= long.length * SAME_QUOTE_RATIO && long.includes(short);
}

/** 摘的是同一句的不同部分：一段包含另一段，或者首尾有一截重合。 */
function overlaps(a: string, b: string): boolean {
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  if (short.length < DISTINCT_QUOTE_CHARS) return false;
  if (long.includes(short)) return true;
  for (let size = short.length - 1; size >= DISTINCT_QUOTE_CHARS; size -= 1)
    if (long.endsWith(short.slice(0, size)) || long.startsWith(short.slice(-size))) return true;
  return false;
}

function insertPoint(
  db: LibraryDb,
  documentId: string,
  point: ReadPoint & {
    id: string;
    position: number;
    originKey: string | null;
    originText: string | null;
    edited: boolean;
  },
): void {
  db.prepare(
    `INSERT INTO points (id, document_id, position, text, date_from, date_to, date_text, department,
      department_key, section, anchor, quote, origin_key, origin_text, edited, search_text)
    VALUES (:id, :document_id, :position, :text, :date_from, :date_to, :date_text, :department,
      :department_key, :section, :anchor, :quote, :origin_key, :origin_text, :edited, :search_text)`,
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
    origin_text: point.originText,
    edited: point.edited ? 1 : 0,
    search_text: joinSearchText([point.text, point.section, point.department]),
  });
}
