import type { EditPlaceNow } from "#src/connectors/editingData.js";
import { digestOf } from "./operation.js";

/** 视图名不能重复，已经有了就在后面加序号。 */
export function freeName(wanted: string, taken: ReadonlySet<string>): string {
  if (!taken.has(wanted)) return wanted;
  let number = 2;
  while (taken.has(`${wanted} ${number}`)) number++;
  return `${wanted} ${number}`;
}

export const written = (shown: string): EditPlaceNow => ({
  state: "as-written",
  shown,
  place: null,
  mark: null,
});

/** 视图里现在的条件和要设的比；还没有条件时 now 为空。 */
export function filterPlace(now: unknown, wanted: unknown, name: string): EditPlaceNow {
  if (!now) return { state: "as-before" };
  return digestOf(now) === digestOf(wanted) ? written(name) : { state: "different", shown: name };
}
