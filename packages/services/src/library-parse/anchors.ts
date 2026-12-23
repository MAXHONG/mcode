import type { ParsedDocument } from "./contract.js";

/** 去掉引号和序号后的定位符：同一 scope 内按 from..to 比较位置。 */
interface Location {
  scope: string;
  from: number;
  to: number;
  /** `#N`：同一段或同一页里的第几块。 */
  part: number | null;
}

export function columnName(column: number): string {
  let name = "";
  for (let rest = column; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  }
  return name;
}

/** `B12` → { column: 2, row: 12 }；不是单元格引用时返回 null。 */
export function parseCellRef(text: string): { column: number; row: number } | null {
  const match = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/u.exec(text);
  if (!match) return null;
  let column = 0;
  for (const char of match[1]!.toUpperCase()) column = column * 26 + char.charCodeAt(0) - 64;
  return { column, row: Number(match[2]) };
}

/** 与 Excel 相同：不是普通标识符的表名加单引号。 */
export function formatSheetName(name: string): string {
  return /^[A-Za-z_\u00C0-\uFFFF][\w.\u00C0-\uFFFF]*$/u.test(name) && !parseCellRef(name)
    ? name
    : `'${name.replaceAll("'", "''")}'`;
}

export function lineAnchor(from: number, to = from): string {
  return to > from ? `L${from}-L${to}` : `L${from}`;
}

function parseSheetLocation(anchor: string): Omit<Location, "part"> | null {
  const bang = anchor.lastIndexOf("!");
  if (bang < 1) return null;
  const [start = "", end = start] = anchor.slice(bang + 1).split(":");
  const from = parseCellRef(start)?.row;
  const to = parseCellRef(end)?.row;
  if (from === undefined || to === undefined) return null;
  const quoted = /^'(.*)'$/su.exec(anchor.slice(0, bang));
  const name = quoted ? quoted[1]!.replaceAll("''", "'") : anchor.slice(0, bang);
  return { scope: `sheet:${name}`, from: Math.min(from, to), to: Math.max(from, to) };
}

function parseLocation(anchor: string): Location | null {
  const suffix = /#(\d+)$/u.exec(anchor);
  const body = suffix ? anchor.slice(0, suffix.index) : anchor;
  const part = suffix ? Number(suffix[1]) : null;
  const lines = /^L(\d+)(?:-L?(\d+))?$/u.exec(body);
  if (lines) {
    const from = Number(lines[1]);
    return { scope: "line", from, to: Number(lines[2] ?? from), part };
  }
  const item = /^(p|page):(\d+)$/u.exec(body);
  if (item) return { scope: item[1]!, from: Number(item[2]), to: Number(item[2]), part };
  const table = /^t:(\d+)(?:\/r(\d+)(?:c\d+)?)?$/u.exec(body);
  if (table) {
    const row = Number(table[2] ?? 1);
    return { scope: `table:${table[1]}`, from: row, to: row, part };
  }
  const sheet = parseSheetLocation(body);
  return sheet ? { ...sheet, part } : null;
}

interface AnchorIndex {
  exact: ReadonlyMap<string, number>;
  byScope: ReadonlyMap<string, ReadonlyArray<{ location: Location; index: number }>>;
}

/** 解析结果不会再改，而大表格要连续查上万行，所以每份文档只解析一遍定位符。 */
const indexes = new WeakMap<ParsedDocument, AnchorIndex>();

function anchorIndexOf(document: ParsedDocument): AnchorIndex {
  const known = indexes.get(document);
  if (known) return known;
  const exact = new Map<string, number>();
  const byScope = new Map<string, Array<{ location: Location; index: number }>>();
  document.blocks.forEach(({ anchor }, index) => {
    if (!exact.has(anchor)) exact.set(anchor, index);
    const location = parseLocation(anchor);
    if (!location) return;
    const entries = byScope.get(location.scope);
    if (entries) entries.push({ location, index });
    else byScope.set(location.scope, [{ location, index }]);
  });
  const created = { exact, byScope };
  indexes.set(document, created);
  return created;
}

/**
 * 找到包含定位符的 block 下标，找不到返回 -1。
 * 先按原样匹配；带 `#N` 的定位符只能原样匹配，避免文档改动后指到别的段落。
 */
export function findBlockIndex(document: ParsedDocument, anchor: string): number {
  const { exact, byScope } = anchorIndexOf(document);
  const sameAnchor = exact.get(anchor);
  if (sameAnchor !== undefined) return sameAnchor;
  const target = parseLocation(anchor);
  if (!target || target.part !== null) return -1;
  const candidates = byScope.get(target.scope) ?? [];
  if (target.scope.startsWith("table:")) {
    // 长表格按行拆成多块，后面的块以起始行 `t:2/r42` 定位；取起始行不超过目标行的最后一块。
    return candidates.findLast(({ location }) => location.from <= target.from)?.index ?? -1;
  }
  let found = -1;
  let smallest = Number.POSITIVE_INFINITY;
  const isSheet = target.scope.startsWith("sheet:");
  for (const { location, index } of candidates) {
    if (location.from > target.from || location.to < target.from) continue;
    // 工作表名借用了 A1；第 1 行就是记录的表里，要找的是那条记录。
    const isSheetName = isSheet && document.blocks[index]!.kind === "heading";
    // 跨多块的范围取起点所在的块；能整段包含的块优先，其中范围最小的最准确。
    const span =
      location.to - location.from + (location.to < target.to ? 1e9 : 0) + (isSheetName ? 1e8 : 0);
    if (span < smallest) {
      smallest = span;
      found = index;
    }
  }
  return found;
}
