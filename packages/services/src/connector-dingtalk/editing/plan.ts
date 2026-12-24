import { createHash } from "node:crypto";
import type { EditColumnType, EditLoss, EditSkipReason, EditSpot } from "@mcode/shared";
import type { EditStepPlace, PreparedChange, SkippedPlace } from "../../connectors/editingData.js";

/** 拆步骤时各类文档共用的小工具。 */

export const EVERYWHERE: EditSpot = { kind: "document" };

export function skip(
  item: number,
  spot: EditSpot,
  reason: EditSkipReason,
  extra: { columnId?: string; expects?: EditColumnType } = {},
): SkippedPlace {
  const { columnId = null, expects } = extra;
  return { item, columnId, spot, reason, ...(expects ? { expects } : {}) };
}

/** 退回时跳过的一处：item 是它在 step.places 里的下标。 */
export function skipPlace(
  item: number,
  { spot, columnId }: Pick<EditStepPlace, "spot" | "columnId">,
  reason: EditSkipReason,
): SkippedPlace {
  return { item, columnId, spot, reason };
}

export function prepared(
  steps: PreparedChange["steps"],
  skipped: readonly SkippedPlace[] = [],
): PreparedChange {
  return { steps, skipped, affectsEveryone: false };
}

/** 用户要删的几处；加得回来的，要在计划里说明哪些内容加不回来。 */
export function preparedRemoval(
  steps: PreparedChange["steps"],
  skipped: readonly SkippedPlace[],
  loses: readonly EditLoss[],
): PreparedChange {
  const isUndoable = steps.some(({ places }) => places.some(({ undoable }) => undoable));
  return { ...prepared(steps, skipped), ...(isUndoable ? { undoLoses: loses } : {}) };
}

/** 退回做出来的几处不再给退回。 */
export function notUndoable(places: readonly EditStepPlace[]): PreparedChange {
  return prepared(
    [],
    places.map((place, item) => skipPlace(item, place, "not-undoable")),
  );
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let from = 0; from < items.length; from += size) chunks.push(items.slice(from, from + size));
  return chunks;
}

/** 只用来比较是不是同一份内容。 */
export const digestOfValue = (value: unknown): string =>
  createHash("sha256").update(JSON.stringify(value)).digest("base64url");

/** 视图不能重名，被占了就在后面加数字。 */
export function unusedName(name: string, used: readonly string[]): string {
  let unused = name;
  for (let index = 2; used.includes(unused); index++) unused = `${name} ${index}`;
  return unused;
}
