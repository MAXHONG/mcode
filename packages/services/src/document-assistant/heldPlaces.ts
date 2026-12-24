import { randomUUID } from "node:crypto";
import type { AssistantDanger } from "@mcode/shared";
import { narrowChange, withNewOptions, writtenTexts } from "./changeShape.js";
import { mainDanger } from "./dangers.js";
import type { AssistantDb } from "./database.js";
import { updateChange } from "./ledgerStore.js";
import type { PendingChange } from "./pendingChanges.js";
import { columnsOf, effectsOf, insertItems, labelsOf, workOf } from "./planStore.js";

/** 同意的时候没有说到的一处：先不写，攒到最后问用户。 */
export interface HeldPlace {
  place: PendingChange["places"][number];
  dangers: readonly AssistantDanger[];
  before: string | null;
  after: string | null;
}

/** 从原来那一项里挪出来，成为还没有同意的一项；同一种危险的放在一起。 */
export function holdPlaces(
  db: AssistantDb,
  { item, change }: PendingChange,
  held: readonly HeldPlace[],
  existingOptions: (columnId: string) => readonly string[],
): void {
  for (const group of Map.groupBy(held, ({ dangers }) => mainDanger(dangers)).values()) {
    const places = group.map(({ place }) => place);
    const dangers = [...new Set(group.flatMap((entry) => entry.dangers))];
    const only = narrowChange(change, places);
    const widened = dangers.includes("new-option")
      ? withNewOptions(
          only.change,
          places.map((place) => ({ ...place, target: only.targets.indexOf(place.target) })),
          existingOptions,
        )
      : only.change;
    const id = randomUUID();
    const work = workOf(item);
    const comment = work?.kind === "comments" ? work.each[places[0]!.row.target] : undefined;
    const labels = labelsOf(item);
    // 加行时一处就是一行，不分列。
    const isWholeRow = places.some(({ columnId }) => columnId === null);
    const columns = columnsOf(item)
      .map((columnId, index) => ({ columnId, label: labels[index] ?? "" }))
      .filter(({ columnId }) => isWholeRow || places.some((place) => place.columnId === columnId));
    insertItems(db, item.task_id, null, [
      {
        id,
        document: item.document,
        action: item.action,
        text: item.text,
        count: group.length,
        hidden: 0,
        // 没存成版本才挪出来的，整篇也退不回来了，由打勾说明。
        effects: effectsOf(item).filter(
          (effect) => effect !== "whole-undo" || !dangers.includes("irreversible"),
        ),
        gridId: item.grid_id,
        grid: item.grid,
        columns: columns.map(({ columnId }) => columnId),
        labels: columns.map(({ label }) => label),
        addedAt: item.added_at,
        isWrittenLater: item.written_later === 1,
        danger: mainDanger(dangers),
        dangers,
        work:
          work?.kind === "comments" && comment
            ? { ...work, each: [{ ...comment, change: widened }] }
            : { kind: "change", change: widened },
        places: [],
      },
    ]);
    for (const { place, before, after } of group)
      updateChange(db, place.row.id, {
        item_id: id,
        target: only.targets.indexOf(place.target),
        before: before ?? place.row.before,
        after: after ?? writtenTexts(change, place).join("\n"),
      });
  }
}
