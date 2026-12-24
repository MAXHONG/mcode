import { ConnectorError } from "@mcode/shared";
import type { DocumentEditing, EditingAccountRef } from "#src/connectors/editing.js";
import type {
  ConnectorDocumentRef,
  DocumentComment,
  EditChange,
  EditPage,
  EditPlaceNow,
  EditRequest,
  EditStep,
  EditStepPlace,
  PreparedChange,
  SentStep,
  SkippedPlace,
  TextBlock,
} from "#src/connectors/editingData.js";

/**
 * 两个最小的例子：筛选后填 120 格再逐处退回；处理 10 条评论。run 是写每一步的固定顺序。
 * 省掉了隔几秒再核对、限流时等待、conflict 的次数上限、换进程接手、撤掉做了一半的一串步骤，规则见同目录的
 * CONTRACT.md。
 */

/** 账本的最小样子。先存再发：程序断在哪里，重启后都能从账本接着核对。 */
export interface ExampleLedger {
  skipped(places: readonly SkippedPlace[]): Promise<void>;
  sending(step: EditStep): Promise<void>;
  settled(step: SentStep, now: readonly EditPlaceNow[]): Promise<void>;
  /** 从库里重读同意记录、停止标记和认领，不用内存里的。 */
  permitted(): Promise<boolean>;
}

export interface ExampleTarget {
  editing: DocumentEditing;
  account: EditingAccountRef;
  ref: ConnectorDocumentRef;
  ledger: ExampleLedger;
  signal: AbortSignal;
}

/** 例一：把“状态”是“待处理”的行都填成“已回复”。返回写成的，留给 undo。 */
export async function markReplied(target: ExampleTarget, gridId: string): Promise<SentStep[]> {
  const { column, rows } = await target.editing.read(
    target.account,
    target.signal,
    async (reading, signal) => {
      const { grids } = await reading.outline(target.ref, signal);
      const column = grids
        .find(({ id }) => id === gridId)
        ?.columns.find(({ name }) => name === "状态");
      if (!column) throw new ConnectorError("not-found");
      const rows = await readAll((cursor) => reading.rows(target.ref, { gridId, cursor }, signal));
      return { column, rows };
    },
  );
  return write(target, {
    action: "set-values",
    gridId,
    columns: [column],
    newOptions: [],
    items: rows
      .filter((row) => row.cells[column.id]?.shown === "待处理")
      .map((row) => ({
        rowId: row.rowId,
        seen: row.mark,
        values: { [column.id]: { kind: "options", names: ["已回复"] } },
      })),
  });
}

/** 从最后一步往前退：几步改过同一处时，才能退回最早的样子。 */
export async function undo(target: ExampleTarget, written: readonly SentStep[]): Promise<void> {
  for (const step of written.toReversed()) await run(target, undoWork(target, step));
}

export interface ExampleCommentPlan {
  comment: DocumentComment;
  /** 把划中的原文换成什么；不用改正文时为 null。 */
  replacement: string | null;
  reply: string;
}

/** 例二：逐条处理评论。先改正文，再回复，最后标成已解决；前一样没有写成，后面的都不做。 */
export async function handleComments(
  target: ExampleTarget,
  plans: readonly ExampleCommentPlan[],
): Promise<void> {
  const { blocks, current } = await target.editing.read(
    target.account,
    target.signal,
    async (reading, signal) => ({
      blocks: await readAll((cursor) => reading.blocks(target.ref, cursor, signal)),
      current: new Map(
        (
          await readAll((cursor) => reading.comments(target.ref, { row: null, cursor }, signal))
        ).map(({ id, mark }) => [id, mark]),
      ),
    }),
  );
  // 两条评论指着同一段时，第二次要用第一次写完之后的 mark，否则会把自己写的当成别人改的。
  const marks = new Map(blocks.map((block) => [block.blockId, block.mark]));
  for (const { comment, replacement, reply } of plans) {
    // 出计划之后又有人回复过，可能说了“不用改”：连正文也不动。
    if (current.get(comment.id) !== comment.mark) continue;
    if (!comment.repliesComplete || !comment.canReply) continue;
    if (replacement !== null) {
      const block = findQuoted(blocks, comment.quote);
      if (!block) continue;
      const seen = marks.get(block.blockId) ?? block.mark;
      const item = { blockId: block.blockId, seen, find: comment.quote, text: replacement };
      const mark = latestMark(await write(target, { action: "set-text", items: [item] }));
      if (mark === null) continue;
      marks.set(block.blockId, mark);
    }
    const commentId = comment.id;
    const seen = latestMark(
      await write(target, { action: "reply", commentId, seen: comment.mark, text: reply }),
    );
    if (seen === null || !comment.canResolve) continue;
    await write(target, { action: "resolve", commentId, seen, resolved: true });
  }
}

/** 平台只给划中的原文：在全文里恰好出现一次才算找到，不猜。 */
function findQuoted(blocks: readonly TextBlock[], quote: string): TextBlock | null {
  if (!quote) return null;
  const hits = blocks.filter(({ text }) => text.includes(quote));
  const [block] = hits;
  if (!block || hits.length > 1) return null;
  return block.text.indexOf(quote) === block.text.lastIndexOf(quote) ? block : null;
}

function latestMark(written: readonly SentStep[]): string | null {
  return written.at(-1)?.places.at(-1)?.mark ?? null;
}

/** 一次要做的事。narrowed 只留下其中几处，用在整步因为一处变了而没有发出的时候。 */
interface Work {
  prepare(): Promise<PreparedChange>;
  narrowed(places: readonly EditStepPlace[]): Work;
}

function changeWork(target: ExampleTarget, change: EditChange): Work {
  const { editing, account, ref, signal } = target;
  return {
    prepare: () => editing.prepare(account, ref, change, signal),
    narrowed: (places) => changeWork(target, onlyPlaces(change, places)),
  };
}

function undoWork(target: ExampleTarget, step: SentStep): Work {
  const { editing, account, ref, signal } = target;
  return {
    prepare: () => editing.prepareUndo(account, ref, step, signal),
    narrowed: (places) => {
      const wanted = new Set(places.map(({ item }) => item));
      return undoWork(target, {
        ...step,
        places: step.places.filter((_, index) => wanted.has(index)),
      });
    },
  };
}

function write(target: ExampleTarget, change: EditChange): Promise<SentStep[]> {
  return run(target, changeWork(target, change));
}

/** 返回的每一步只含核对到已经写成的处。 */
async function run(target: ExampleTarget, work: Work): Promise<SentStep[]> {
  const { editing, account, ref, ledger, signal } = target;
  const { steps, skipped } = await work.prepare();
  await ledger.skipped(skipped);
  const written: SentStep[] = [];
  let previous: SentStep | null = null;
  for (const step of steps) {
    if (step.followsPrevious && !previous) continue;
    const request: EditRequest = {
      request: step.request,
      grant: step.grant,
      previous: step.followsPrevious ? (previous?.receipt ?? null) : null,
    };
    previous = null;
    await ledger.sending(step);
    let receipt: string | null = null;
    try {
      const result = await editing.apply(account, ref, request, () => ledger.permitted(), signal);
      if (result.state === "not-permitted") break;
      if (result.state !== "refused") receipt = result.receipt;
    } catch (error) {
      if (!(error instanceof ConnectorError && error.code === "conflict")) throw error;
      // 有一处变了，整步没有发出：只拿这一步的几处重新拆一次，变了的会进 skipped，其余照做。
      written.push(...(await run(target, work.narrowed(step.places))));
      continue;
    }
    const sent = {
      ...request,
      receipt,
      places: step.places.map((place) => ({ ...place, mark: null })),
    };
    const checked = await editing.check(account, ref, sent, signal);
    await ledger.settled(sent, checked.places);
    const places = sent.places.flatMap((place, index) => {
      const now = checked.places[index];
      return now?.state === "as-written"
        ? [{ ...place, place: now.place ?? place.place, mark: now.mark }]
        : [];
    });
    if (places.length === 0) continue;
    previous = { ...sent, receipt: checked.receipt, places };
    written.push(previous);
  }
  return written;
}

/** 按 item 和 columnId 挑，不能按位置对：驱动可能调整过顺序，同一行里不用改的几列已经跳过了。 */
function onlyPlaces(change: EditChange, places: readonly EditStepPlace[]): EditChange {
  const wanted = Map.groupBy(places, ({ item }) => item);
  switch (change.action) {
    case "set-text":
      return { ...change, items: change.items.filter((_, item) => wanted.has(item)) };
    case "set-values":
      return {
        ...change,
        items: change.items.flatMap((row, item) => {
          const columns = new Set(wanted.get(item)?.map(({ columnId }) => columnId));
          const values = Object.entries(row.values).filter(([columnId]) => columns.has(columnId));
          return values.length > 0 ? [{ ...row, values: Object.fromEntries(values) }] : [];
        }),
      };
    // 其余的动作，两个例子里每次只有一处。
    default:
      return change;
  }
}

async function readAll<T>(page: (cursor: string | null) => Promise<EditPage<T>>): Promise<T[]> {
  const items: T[] = [];
  let cursor: string | null = null;
  do {
    const next: EditPage<T> = await page(cursor);
    items.push(...next.items);
    cursor = next.nextCursor;
  } while (cursor !== null);
  return items;
}
