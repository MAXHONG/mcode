import { ConnectorError } from "@mcode/shared";
import type { RemoteSheet } from "../library/remote.js";
import { columnIndex, formatArea, parseArea, parseCsv, type SheetArea } from "./csvPage.js";
import {
  isObject,
  type JsonObject,
  requireId,
  requireList,
  requireObject,
  requireText,
} from "./shape.js";
import type { CallTool } from "./toolCaller.js";
import type { CallOptions } from "./toolClient.js";

/** 与资料库的解析上限一致，多读也用不上；多一行是表头。 */
const MAX_ROWS = 20_001;
const MAX_COLUMNS = 60;
const MAX_CELLS = 200_000;

interface SheetReading {
  sheet: RemoteSheet;
  pages: number;
}

/** 在线表格的全部工作表，内容是格式化后的展示值。 */
export async function readWorkbook(
  call: CallTool,
  nodeId: string,
  options: CallOptions,
): Promise<RemoteSheet[]> {
  const before = await readRevision(call, nodeId, options);
  const first = await readSheets(call, nodeId, options);
  const after = await readRevision(call, nodeId, options);
  if (after === before) return first.map(({ sheet }) => sheet);
  const second = await readSheets(call, nodeId, options);
  if ((await readRevision(call, nodeId, options)) === after) {
    return second.map(({ sheet }) => sheet);
  }
  // 一直有人在改：分几页读的表可能漏行或重复，不能拿来当完整数据统计。
  return second.map(({ sheet, pages }) => (pages > 1 ? { ...sheet, truncated: true } : sheet));
}

async function readRevision(call: CallTool, nodeId: string, options: CallOptions): Promise<number> {
  const { revision } = await call("sheet", "get_sheet_revision", { nodeId }, options);
  if (typeof revision !== "number") throw new ConnectorError("platform-changed");
  return revision;
}

async function readSheets(
  call: CallTool,
  nodeId: string,
  options: CallOptions,
): Promise<SheetReading[]> {
  const listed = requireList(await call("sheet", "get_all_sheets", { nodeId }, options), "sheets");
  const readings: SheetReading[] = [];
  let cells = 0;
  for (const item of listed.map(requireObject)) {
    const reader = new SheetReader(call, { nodeId, sheetId: requireId(item, "sheetId") }, options);
    const reading = await reader.read(requireText(item, "name"), MAX_CELLS - cells);
    cells += reader.cellCount;
    readings.push(reading);
  }
  return readings;
}

/** 一张工作表。行列都换算成平台上的真实位置：第 0 列始终是 A 列。 */
class SheetReader {
  private readonly rows: string[][] = [];
  private readonly rowNumbers: number[] = [];
  private pages = 0;
  cellCount = 0;

  constructor(
    private readonly call: CallTool,
    private readonly target: { nodeId: string; sheetId: string },
    private readonly options: CallOptions,
  ) {}

  async read(name: string, cellBudget: number): Promise<SheetReading> {
    const info = await this.call(
      "sheet",
      "get_sheet",
      { ...this.target, include: ["hidden_rows"] },
      this.options,
    );
    // 官方说明：-1 表示整张表是空的。再去读内容可能报参数错误，连累整份文件。
    const complete =
      info.lastNonEmptyRow === -1 || (await this.readRows(usedArea(info), cellBudget));
    const sheet: RemoteSheet = {
      name,
      rows: this.rows,
      rowNumbers: this.rowNumbers,
      merges: this.merges(info),
      hiddenRows: this.hiddenRows(info),
      hidden: /hidden/iu.test(typeof info.visibility === "string" ? info.visibility : ""),
      truncated: !complete,
    };
    return { sheet, pages: this.pages };
  }

  /** 返回有没有读全。used 为 null 时不知道表有多大，第一次由平台决定从哪里读起。 */
  private async readRows(used: SheetArea | null, cellBudget: number): Promise<boolean> {
    let target = used && clip(used);
    let complete = !used || isWhole(used);
    while (this.cellCount < cellBudget) {
      const page = await this.call(
        "sheet",
        "get_range_as_csv",
        {
          ...this.target,
          annotateRowNumbers: false,
          valueRenderOption: "formatted_value",
          ...(target ? { range: formatArea(target) } : {}),
        },
        this.options,
      );
      this.pages++;
      const last = this.append(page, target?.top ?? 1);
      if (typeof page.hasMore !== "boolean") throw new ConnectorError("platform-changed");
      if (!page.hasMore) return complete;
      // 说还有，却一行都没有给：再读也是同样的结果。
      if (last === null) throw new ConnectorError("platform-changed");
      if (!target) {
        const resolved = parseArea(page.resolvedRange);
        target = clip(resolved);
        complete = isWhole(resolved);
      }
      if (last >= target.bottom) return false;
      target = { ...target, top: last + 1 };
    }
    return false;
  }

  /** 登记这一页，返回最后一行的行号；没有内容时为 null。 */
  private append(page: JsonObject, top: number): number | null {
    const text = requireText(page, "csv");
    const numbers = requireList(page, "rowIndices");
    const columns = requireList(page, "colIndices").map(columnIndex);
    const records = numbers.length === 0 && text === "" ? [] : parseCsv(text);
    // 结尾多一个换行时会多出一条空记录。
    if (records.length === numbers.length + 1 && isBlank(records.at(-1)!)) records.pop();
    if (records.length !== numbers.length) throw new ConnectorError("platform-changed");
    let previous = top - 1;
    for (const [index, record] of records.entries()) {
      const number = numbers[index];
      if (typeof number !== "number" || !Number.isInteger(number) || number <= previous) {
        throw new ConnectorError("platform-changed");
      }
      previous = number;
      const row = placeCells(record, columns);
      this.cellCount += row.length;
      this.rows.push(row);
      this.rowNumbers.push(number);
    }
    return records.length > 0 ? previous : null;
  }

  private merges(info: JsonObject): NonNullable<RemoteSheet["merges"]> {
    return optionalList(info, "mergedRanges").flatMap((range) => {
      const { top, bottom, left, right } = parseArea(range);
      const rows = this.rowSpan(top, bottom);
      return rows ? [{ ...rows, left, right }] : [];
    });
  }

  private hiddenRows(info: JsonObject): number[] {
    return optionalList(info, "hiddenRows").flatMap((item) => {
      const { startRow, endRow } = requireObject(item);
      if (typeof startRow !== "number" || typeof endRow !== "number") {
        throw new ConnectorError("platform-changed");
      }
      const rows = this.rowSpan(startRow, endRow);
      return rows
        ? Array.from({ length: rows.bottom - rows.top + 1 }, (_, index) => rows.top + index)
        : [];
    });
  }

  /** 真实行号换成 rows 里的下标；没有读到的行不算。 */
  private rowSpan(from: number, to: number): { top: number; bottom: number } | null {
    const top = this.firstRowFrom(from);
    const bottom = this.firstRowFrom(to + 1) - 1;
    return bottom >= top ? { top, bottom } : null;
  }

  /** 行号是递增的，用二分查找：合并区域可能有几万个，逐行找会让整个服务停住几秒。 */
  private firstRowFrom(number: number): number {
    let low = 0;
    let high = this.rowNumbers.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.rowNumbers[middle]! < number) low = middle + 1;
      else high = middle;
    }
    return low;
  }
}

function clip({ top, bottom, left, right }: SheetArea): SheetArea {
  return {
    top,
    bottom: Math.min(bottom, top + MAX_ROWS - 1),
    left,
    right: Math.min(right, Math.max(left, MAX_COLUMNS - 1)),
  };
}

function isWhole(area: SheetArea): boolean {
  const { bottom, right } = clip(area);
  return bottom === area.bottom && right === area.right;
}

/** 有内容的范围。平台没给时不当成空表，改为不带范围去读。 */
function usedArea(info: JsonObject): SheetArea | null {
  const { nonEmptyRange } = info;
  if (!isObject(nonEmptyRange) || !nonEmptyRange.range) return null;
  return parseArea(nonEmptyRange.range);
}

function placeCells(record: readonly string[], columns: readonly number[]): string[] {
  if (record.length !== columns.length && !isBlank(record)) {
    throw new ConnectorError("platform-changed");
  }
  const row: string[] = [];
  for (const [index, column] of columns.entries()) row[column] = record[index] ?? "";
  return Array.from(row, (cell) => cell ?? "");
}

const isBlank = (record: readonly string[]) => record.length === 1 && record[0] === "";

function optionalList(source: JsonObject, key: string): unknown[] {
  return source[key] === undefined || source[key] === null ? [] : requireList(source, key);
}
