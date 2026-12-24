import { ConnectorError } from "@mcode/shared";
import { columnIndex, formatArea, parseArea, type SheetArea } from "../csvPage.js";
import { isInconclusive } from "../failures.js";
import { isObject, type JsonObject, optionalText, requireList, requireObject } from "../shape.js";
import type { EditScope } from "./scope.js";
import { readSheetInfo, readSheetRows, rowsPerCall } from "./sheetGrid.js";
import { type CellFacts, type Dropdown, PLAIN_CELL } from "./sheetValues.js";

/** 格子的附加情况：下拉列表、勾选框、图片、链接和显示格式。读格子内容的那个接口看不出来。 */

export type DropdownArea = Dropdown & { area: SheetArea };

/** 这一块里的下拉列表。 */
export async function readDropdowns(
  scope: EditScope,
  sheetId: string,
  area: SheetArea,
): Promise<DropdownArea[]> {
  const body = await scope.read("sheet", "get_dropdown_lists", {
    nodeId: scope.nodeId,
    sheetId,
    range: formatArea(area),
  });
  const options = new OptionReader(scope);
  const found: DropdownArea[] = [];
  for (const item of requireList({ list: body.dataValidations ?? [] }, "list").map(requireObject)) {
    const names = await options.read(item.conditionValues, item.sourceRange);
    for (const range of requireList(item, "ranges")) found.push({ names, area: parseArea(range) });
  }
  return found;
}

/** 隔得不远的几行一次读完，不为中间空着的几千行去读。 */
const NEARBY = 100;

/** rows 里每一行的这几列。 */
export async function readCellFacts(
  scope: EditScope,
  sheetId: string,
  rows: readonly number[],
  columns: readonly number[],
): Promise<(row: number, column: number) => CellFacts> {
  const facts = new Map<string, CellFacts>();
  if (rows.length === 0 || columns.length === 0) return () => PLAIN_CELL;
  const options = new OptionReader(scope);
  const wide = { left: Math.min(...columns), right: Math.max(...columns) };
  const most = rowsPerCall({ ...wide, top: 1, bottom: 1 });
  const spans: Array<[number, number]> = [];
  for (const row of [...new Set(rows)].toSorted((left, right) => left - right)) {
    const last = spans.at(-1);
    if (last && row <= last[1] + NEARBY && row - last[0] < most) last[1] = row;
    else spans.push([row, row]);
  }
  for (const [top, bottom] of spans) {
    const body = await scope.read("sheet", "get_cell_infos", {
      nodeId: scope.nodeId,
      sheetId,
      range: formatArea({ ...wide, top, bottom }),
    });
    if (body.hasMore === true) throw new ConnectorError("document-too-large");
    const letters = requireList(body, "colIndices").map(columnIndex);
    const numbers = requireList(body, "rowIndices");
    for (const [index, line] of requireList(body, "cells").entries()) {
      for (const [offset, cell] of requireList({ line }, "line").entries())
        facts.set(`${String(numbers[index])}:${letters[offset]}`, await toFacts(cell, options));
    }
  }
  return (row, column) => facts.get(`${row}:${column}`) ?? PLAIN_CELL;
}

async function toFacts(cell: unknown, reader: OptionReader): Promise<CellFacts> {
  const { dataValidation, richText, hyperlink, cellStyles } = isObject(cell) ? cell : {};
  const validation = isObject(dataValidation) ? dataValidation : {};
  const { type, options, sourceRange, enableMultiSelect, checked } = validation;
  const choices = Array.isArray(options) ? options.map(requireObject) : null;
  const texts = isObject(richText) && Array.isArray(richText.texts) ? richText.texts : null;
  const names =
    type === "dropdown"
      ? await reader.read(choices?.map(({ value }) => value) ?? null, sourceRange)
      : null;
  const extras: JsonObject = {};
  if (names !== null) {
    // 选项和来源只能写一样；来源已经坏了的读不出选项，写回去平台也不收。
    const from = choices
      ? { options: choices.map(optionOf) }
      : { sourceRange: areaOf(sourceRange) };
    extras.dataValidation = { type, ...from, enableMultiSelect: enableMultiSelect === true };
  } else if (type === "checkbox") extras.dataValidation = { type, checked: checked === true };
  if (isObject(hyperlink) && LINKS.has(hyperlink.type) && optionalText(hyperlink, "link"))
    extras.hyperlink = { type: hyperlink.type, link: hyperlink.link };
  return {
    dropdown: type === "dropdown" ? { names } : null,
    checkbox: type === "checkbox",
    segments: texts?.filter(isObject) ?? null,
    format: (isObject(cellStyles) && optionalText(cellStyles, "numberFormat")) || null,
    extras,
  };
}

/** 平台能写回去的几种整格链接：网址、工作表、一块区域。 */
const LINKS = new Set<unknown>(["path", "sheet", "range"]);

const optionOf = ({ value, color }: JsonObject): JsonObject => ({
  value: String(value),
  ...(typeof color === "string" && color ? { color } : {}),
});

const areaOf = (range: unknown): JsonObject => {
  const { sheetId, a1Notation } = requireObject(range);
  return { sheetId, a1Notation };
};

/** 下拉有哪些选项。选项放在别的格子里的，把那些格子读出来，同一处只读一次。 */
class OptionReader {
  private readonly known = new Map<string, Promise<string[] | null>>();

  constructor(private readonly scope: EditScope) {}

  async read(values: unknown, source: unknown): Promise<string[] | null> {
    if (Array.isArray(values)) return values.map(String);
    if (!isObject(source)) return null;
    const key = JSON.stringify(source);
    const names = this.known.get(key) ?? this.readSource(source);
    this.known.set(key, names);
    return names;
  }

  private async readSource({ sheetId, a1Notation }: JsonObject): Promise<string[] | null> {
    try {
      const { top, bottom, left, right } = parseArea(a1Notation);
      const info = await readSheetInfo(this.scope, String(sheetId));
      const rows = await readSheetRows(this.scope, info, top, bottom);
      const names = rows.flatMap(({ cells }) =>
        cells.slice(left, right + 1).map(({ shown }) => shown.trim()),
      );
      return [...new Set(names.filter(Boolean))];
    } catch (error) {
      this.scope.signal.throwIfAborted();
      // 引用坏了，或写成整行、整列：说不清有哪些选项，这一列就先不写。
      if (!isInconclusive(error)) throw error;
      return null;
    }
  }
}
