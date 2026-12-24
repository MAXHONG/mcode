import { ConnectorError, connectorErrorCode } from "@mcode/shared";
import type { EditChange, PreparedChange } from "#src/connectors/editingData.js";
import { gridRowRules } from "#src/connectors/gridRows.js";
import { readAgain } from "./abort.js";
import { narrowChange, placeKey, type PlaceKey, withNewOptions } from "./changeShape.js";
import { dangersOfPlace, knownText } from "./dangers.js";
import type { OpenDocument } from "./documentBook.js";
import type { DocumentReading } from "./documentReading.js";
import { listDocuments } from "./documentStore.js";
import { totalRow } from "./gridSnapshot.js";
import { type HeldPlace, holdPlaces } from "./heldPlaces.js";
import { type ChangeRow, updateChange } from "./ledgerStore.js";
import { type PendingChange, seenMark } from "./pendingChanges.js";
import { dangersOf } from "./planStore.js";
import { chainsOf, sendChain } from "./stepChain.js";
import type { TaskSession } from "./taskSession.js";
import { toWriteFailure } from "./taskStop.js";
import { hasNewWords, userWords } from "./threadStore.js";

/** 有一处变了，整步就没有发出：剩下的重新拆，同一处最多试三次。 */
const MAX_TRIES = 3;

type FindRow = (target: number, columnId: string | null) => ChangeRow;

/**
 * 交给连接器拆成一步一步，逐步写。没有发出的留在 ready，由调用的人再来一次；用户又说了话时也停在两步之间。
 */
export class ChangeWriter {
  private readonly tries = new Map<string, number>();

  constructor(
    private readonly session: TaskSession,
    private readonly reading: DocumentReading,
  ) {}

  async write(document: OpenDocument, pending: PendingChange): Promise<void> {
    const { session } = this;
    const { item } = pending;
    const change = await this.placed(document, pending.change);
    const prepared = await this.prepare(document, change);
    if (!prepared) return this.leaveForRetry(pending.places.map(({ row }) => row.id));
    const rowOf = rowFinder(pending);
    // 挪出去几处以后要重新拆：同一步里还有别的处。
    if (await this.setAside(document, pending, prepared, rowOf)) return;
    for (const steps of chainsOf(prepared)) {
      if (await session.read((db) => hasNewWords(db, session.taskId))) return;
      const again = await sendChain(session, {
        kind: "do",
        document,
        itemId: item.id,
        steps,
        placeOf: (place) => ({
          changeId: rowOf(place.item, place.columnId).id,
          seen: seenMark(change, place.item),
        }),
      });
      await this.leaveForRetry(again);
      // 段落按顺序插：前面的没有插进去，后面的不能先插。
      if (again.length > 0 && change.action === "insert-text") return;
    }
  }

  /** 读到一半文档变了时返回 null，过一会儿重新拆。 */
  private async prepare(
    document: OpenDocument,
    change: EditChange,
  ): Promise<PreparedChange | null> {
    const { parts, soft } = this.session;
    const { account, ref } = document.online!;
    try {
      return await readAgain(soft, () => parts.editing.prepare(account, ref, change, soft));
    } catch (error) {
      if (connectorErrorCode(error) !== "conflict") throw toWriteFailure(error, document.title);
      return null;
    }
  }

  /**
   * 合计行的内容做的过程中会变（填的格子算了进来、公式的范围扩大了），加行之前按现在的样子重新认。认行的摘要按列记，
   * 所以列也一起换成现在的：期间插过一列的，不换就对不上，或者写错列。
   */
  private async placed(document: OpenDocument, change: EditChange): Promise<EditChange> {
    if (change.action !== "add-rows" || !change.above) return change;
    this.session.memory.book.forget(document.number);
    const snapshot = await this.reading.gridById(document, change.gridId);
    const total = snapshot && totalRow(snapshot)?.row;
    if (!total) return change;
    const { columns } = snapshot.grid;
    const now = new Map(
      change.columns.map((column) => [column.id, gridRowRules.locateColumn(columns, column)]),
    );
    const items = change.items.map(({ values }) =>
      Object.entries(values).map(([id, value]) => [now.get(id) ?? null, value] as const),
    );
    // 有一列找不到了，交给连接器按原来的列说明原因。
    if (items.flat().some(([id]) => id === null)) return change;
    return {
      ...change,
      columns: columns.map(({ id, name }) => ({ id, name })),
      above: { rowId: total.rowId, seen: total.mark },
      items: items.map((values) => ({ values: Object.fromEntries(values) })),
    };
  }

  private async leaveForRetry(changeIds: readonly string[]): Promise<void> {
    const failed = changeIds.filter((id) => {
      const tries = (this.tries.get(id) ?? 0) + 1;
      this.tries.set(id, tries);
      return tries >= MAX_TRIES;
    });
    if (failed.length === 0) return;
    await this.session.save((db) => {
      const at = Date.now();
      for (const id of failed)
        updateChange(db, id, { state: "skipped", reason: "changed-by-others", at });
    });
  }

  /**
   * 写不了的记下原因。同意的时候没有说到的（没存成版本、后来写的内容里有新网址、列里没有的选项）挪出去单独问。
   * 返回有没有挪出去的。
   */
  private async setAside(
    document: OpenDocument,
    pending: PendingChange,
    prepared: PreparedChange,
    rowOf: FindRow,
  ): Promise<boolean> {
    const { session } = this;
    const { change, item } = pending;
    const byRow = new Map(pending.places.map((place) => [place.row.id, place]));
    const held = new Map<string, HeldPlace>();
    const hold = (
      { target, columnId }: PlaceKey,
      why: Pick<HeldPlace, "dangers" | "before" | "after">,
    ) => {
      const place = byRow.get(rowOf(target, columnId).id)!;
      held.set(place.row.id, { place, ...why });
    };
    const accepted = new Set(dangersOf(item));
    const missing = prepared.skipped.filter(({ reason }) => reason === "option-missing");
    // 同意过加新选项还是写不了的，是平台加不了，再问也没有用。
    const { addable, options } = accepted.has("new-option")
      ? { addable: [], options: new Map<string, readonly string[]>() }
      : await this.addableOptions(document, change, missing);
    for (const key of addable) hold(key, { dangers: ["new-option"], before: null, after: null });
    const source = await this.dangerSource(document, pending);
    for (const { places } of prepared.steps)
      for (const place of places) {
        const key = { target: place.item, columnId: place.columnId };
        const found = dangersOfPlace(change, key, place, source);
        if (found.some((danger) => !accepted.has(danger)))
          hold(key, { dangers: found, before: place.before, after: place.after });
      }
    const asked = new Set(addable.map(({ target, columnId }) => placeKey(target, columnId)));
    const skipped = prepared.skipped.filter(
      ({ reason, item: target, columnId }) =>
        reason !== "option-missing" || !asked.has(placeKey(target, columnId)),
    );
    if (skipped.length === 0 && held.size === 0) return false;
    await session.save((db) => {
      const at = Date.now();
      for (const { item: target, columnId, reason, expects = null } of skipped)
        updateChange(db, rowOf(target, columnId).id, { state: "skipped", reason, expects, at });
      if (held.size > 0)
        holdPlaces(db, pending, [...held.values()], (columnId) => options.get(columnId) ?? []);
    });
    return held.size > 0;
  }

  /** 列里没有的选项，先看平台能不能加：加不了的（在线表格的下拉）不拿去问用户。 */
  private async addableOptions(
    document: OpenDocument,
    change: EditChange,
    missing: ReadonlyArray<{ item: number; columnId: string | null }>,
  ): Promise<{ addable: PlaceKey[]; options: Map<string, readonly string[]> }> {
    const options = new Map<string, readonly string[]>();
    if (missing.length === 0 || !("gridId" in change)) return { addable: [], options };
    const grids = await this.reading.grids(document);
    for (const column of grids.find(({ id }) => id === change.gridId)?.columns ?? [])
      options.set(column.id, column.options ?? []);
    const keys = missing.map(({ item, columnId }) => ({ target: item, columnId }));
    const widened = withNewOptions(change, keys, (columnId) => options.get(columnId) ?? []);
    const { change: only, targets } = narrowChange(widened, keys);
    const prepared = await this.prepare(document, only);
    const refused = new Set(
      (prepared?.skipped ?? [])
        .filter(({ reason }) => reason === "option-missing")
        .map(({ item, columnId }) => placeKey(targets[item]!, columnId)),
    );
    const addable = keys.filter(({ target, columnId }) => !refused.has(placeKey(target, columnId)));
    return { addable, options };
  }

  /** 出计划时写好的内容当时已经看过有没有新网址，不再看。 */
  private async dangerSource(document: OpenDocument, { change, isWrittenLater }: PendingChange) {
    const { session, reading } = this;
    // 重启以后还没有读过原文，不读就会把原来就有的网址当成新的。
    if (isWrittenLater && "gridId" in change) await reading.gridById(document, change.gridId);
    else if (isWrittenLater) await reading.text(document);
    return session.read((db, task) => {
      const row = listDocuments(db, task.id).find(({ number }) => number === document.number);
      return {
        restorable: row?.version_state === "saved" && row.restorable === 1,
        known: isWrittenLater
          ? knownText(session.memory, document, userWords(db, task.thread_id))
          : null,
      };
    });
  }
}

/** 加行时连接器可能只说是哪一列不合要求，清单里一行只有一处。 */
function rowFinder({ places }: PendingChange): FindRow {
  const rows = new Map(
    places.map(({ target, columnId, row }) => [placeKey(target, columnId), row]),
  );
  return (target, columnId) => {
    const row = rows.get(placeKey(target, columnId)) ?? rows.get(placeKey(target, null));
    if (!row) throw new ConnectorError("internal");
    return row;
  };
}
