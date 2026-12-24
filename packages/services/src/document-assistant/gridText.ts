import type { EditColumnType } from "@mcode/shared";
import type { EditGap } from "#src/connectors/editingData.js";
import type { OpenDocument } from "./documentBook.js";
import { type GridColumn, type GridSnapshot, type LabeledRow, matchRows } from "./gridSnapshot.js";
import { clipText, listText, oneLine, quoteNames } from "./resultText.js";

/** 一张表给模型看的样子。文档里的文字只在资料标记里面用。 */

export const MAX_CELL_CHARS = 600;
const MAX_LIST_CHARS = 1_500;

const COLUMN_TYPES: Readonly<Record<EditColumnType, string>> = {
  text: "文字",
  number: "数字",
  date: "日期",
  flag: "勾选",
  option: "单选",
  options: "多选",
  people: "人员",
  link: "网址",
  other: "",
};

const GAPS: Readonly<Record<EditGap, string>> = {
  "hidden-records":
    "开了高级权限，用户看不到的记录这里也没有，条数和合计都不能当成全部，要告诉用户",
  "too-wide": "列太多，后面的列没有读到，要告诉用户",
  "pictures-unchecked": "文字都读到了，但没能查清里面有没有图片，不要说读完了整份",
};

/** 行取完了，还是有看不到、没查清的：原因一样的几张表写在一起。 */
export function gapNotes(snapshots: ReadonlyArray<Pick<GridSnapshot, "grid" | "gap">>): string[] {
  const found = Map.groupBy(snapshots, ({ gap }) => gap);
  return [...found].flatMap(([gap, own]) =>
    gap === null ? [] : [`下面的表${GAPS[gap]}：\n${quoteNames(own.map(({ grid }) => grid.name))}`],
  );
}

export function countText(snapshot: GridSnapshot): string {
  const { rows, complete, gap } = snapshot;
  if (!complete) return `只读到前 ${rows.length} 行，没有读全，不能当作总数`;
  const { scanned } = matchRows(snapshot, []);
  const others = rows.length - scanned;
  return [
    `共 ${scanned} 行`,
    ...(others > 0 ? [`另有 ${others} 行是合计或小计`] : []),
    ...(gap === "hidden-records" ? ["可能还有看不到的，不能当作总数"] : []),
  ].join("，");
}

/**
 * 数据行以外的字：表头上面的标题、单位、统计时间；只有表头的空表，就是表头。不给模型看，它会把万元当成元，
 * 或把写了一段说明的表说成空的。key 是记“看过没有”用的。
 */
export function aroundRows({
  grid,
  columns,
  rows,
}: Pick<GridSnapshot, "grid" | "columns" | "rows">): Array<{ key: string; text: string }> {
  const hasHeader = columns.some(({ name }) => name.trim());
  const above = (grid.leading ?? []).map(({ row, text }) => ({
    key: `above ${row} ${text}`,
    text: `${hasHeader ? "表头上面" : ""}第 ${row} 行：${oneLine(text)}`,
  }));
  if (rows.length > 0 || !hasHeader) return above;
  const names = columns.map(({ label }) => label).join(" | ");
  return [...above, { key: `header ${names}`, text: `只有表头：${names}` }];
}

/** 记录表没有行号，用户说不上“第 12 行”是哪一行。 */
export const headLine = ({ kind }: Pick<OpenDocument, "kind">, columns: readonly GridColumn[]) =>
  `${kind === "table" ? "[编号，用户看不到]" : "[行号]"} ${columns.map(({ label }) => label).join(" | ")}`;

export function rowLines(
  rows: readonly LabeledRow[],
  columns: readonly GridColumn[],
  maxCellChars = MAX_CELL_CHARS,
): string[] {
  return rows.map(({ label, row }) => {
    const cells = columns.map(({ id }) => {
      const cell = row.cells[id];
      return clipText(oneLine(cell?.shown ?? ""), maxCellChars);
    });
    return `[${label}]${row.hidden ? "（隐藏）" : ""} ${cells.join(" | ")}`;
  });
}

export function columnText({ label, type, writable, options }: GridColumn): string {
  const kind = COLUMN_TYPES[type];
  const choices = options?.length ? `：${listText(options, "、", MAX_LIST_CHARS)}` : "";
  const notes = [
    ...(kind || choices ? [`${kind}${choices}`] : []),
    ...(writable ? [] : ["不能填"]),
  ];
  return notes.length > 0 ? `${label}（${notes.join("，")}）` : label;
}
