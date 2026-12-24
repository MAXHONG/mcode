import { type AssistantDb, statement } from "./database.js";
import type { PlaceMark } from "./documentStore.js";
import { bodyOf, type LedgerPlace, type StepRow } from "./ledgerStore.js";
import { notedMark } from "./stepBooking.js";

/**
 * 这一步写过的一行，按时间跟着这篇文档之后的每一次写入（别的任务写的、各次退回的都算），找到它现在的位置和
 * 摘要。在线表格按整行认行，不跟的话，AI 自己后来写的旁边一格会让这一格退不了。
 * 跟错了也不会退错：退之前还要和文档里的真实内容比。
 */
export function followLaterWrites(
  db: AssistantDb,
  step: StepRow,
): (from: LedgerPlace) => LedgerPlace {
  const steps = statement(
    db,
    `SELECT steps.* FROM task_documents own
    JOIN task_documents same ON same.connector = own.connector AND same.remote_id = own.remote_id
    JOIN steps ON steps.task_id = same.task_id AND steps.document = same.number
    WHERE own.task_id = ? AND own.number = ? AND steps.settled_at >= ? AND steps.body IS NOT NULL
    ORDER BY steps.settled_at, steps.rowid`,
  ).all(step.task_id, step.document, step.settled_at ?? 0) as unknown as StepRow[];
  /** 写之前的样子 → 依次是第几次写、写成了什么样子。 */
  const writes = new Map<string, Array<{ order: number; place: LedgerPlace }>>();
  for (const [order, later] of steps
    .slice(steps.findIndex(({ id }) => id === step.id) + 1)
    .entries())
    for (const place of bodyOf(later)?.places ?? []) {
      if (!place.place || !place.seen || place.mark === null) continue;
      const key = keyOf(place.seen);
      const known = writes.get(key) ?? [];
      known.push({ order, place });
      writes.set(key, known);
    }
  return (from) => {
    let now = from;
    let last = -1;
    for (;;) {
      const noted = notedMark(now);
      const next = noted && writes.get(keyOf(noted))?.find(({ order }) => order > last);
      if (!next) return now;
      ({ place: now, order: last } = next);
    }
  };
}

const keyOf = ({ gridId, id, mark }: PlaceMark) => JSON.stringify([gridId, id, mark]);
