import { createHash } from "node:crypto";
import { cleanText } from "#src/library-parse/index.js";
import { shapeTable } from "#src/library-parse/tableShape.js";

/**
 * 没有记录编号的表（普通在线表格）怎么找表头、怎么认出还是同一行。几家共用这一份 gridRowRules，驱动只
 * 负责把格子读回来，不各写一套规则。
 */

/** text 是显示的文字；formula 为 true 时是公式本身。 */
export interface GridCell {
  text: string;
  formula?: true;
}

/** 键是 EditColumn.id；空格子可以不列。 */
export type GridCells = Readonly<Record<string, GridCell>>;

export interface GridLine {
  rowId: string;
  cells: GridCells;
}

export interface GridRowRules {
  /**
   * 从原始的行里分出表头和数据，规则和资料库整理表格时相同（library-parse/tableShape.ts），否则同一张表
   * 两边的列名和条数对不上。rows 从第一行开始连续给，空行也给，merges 的行号是 rows 的下标；只是重新
   * 找表头时，给前 40 个有内容的行就够。
   * - header 是表头的第一行；没有表头时为 null，names 都是空字符串；
   * - names 按列号排，和 rows 里的列一一对应，是表头原来的文字，多级表头用“/”连起来。没有写的为空，
   *   重名的照样重名，不像资料库那样补成“列3”“金额(2)”：补出来的名字不能拿来重新找列；
   * - body 是数据行的下标，不含空行；
   * - leading 是表头上面有内容的行；整张表只写了一格时，那一行也在这里。这些行不能丢：标题、单位和统计
   *   时间常常只写在这里。
   */
  split(
    rows: readonly (readonly string[])[],
    merges: ReadonlyArray<{ top: number; bottom: number; left: number; right: number }>,
  ): { header: number | null; names: string[]; body: number[]; leading: number[] };
  /**
   * 现在的哪一列是当时的那一列，返回现在的 id：按表头文字找，恰好一列才算，找不到或重名时为 null。当时
   * 就没有表头文字的只能认列号，那一列现在也没有文字才算。
   */
  locateColumn(columns: readonly GridColumn[], wanted: GridColumn): string | null;
  /** GridRow.mark：每一格单独一个摘要，不含原文，相同内容得到相同的值。 */
  mark(cells: GridCells): string;
  /** 这一格还是不是 mark 里记的样子。 */
  sameCell(mark: string, columnId: string, cells: GridCells): boolean;
  /**
   * 写过 columns 这几列以后的摘要：这几列照写完读回来的 after，其余仍照 before。读回来之前别人可能改了
   * 同一行别的格子，整行照 after 记，就会把别人改的当成自己写的，接着盖掉。
   */
  written(before: string, after: string, columns: ReadonlySet<string>): string;
  /** 和 mark 一模一样的有哪几行，比法和 locate 相同，返回 lines 的下标。 */
  alike(lines: readonly GridLine[], mark: string): number[];
  /**
   * 现在的哪一行是当时的那一行：除了要改的几列（changing）和公式，其余格子全部相同才算。有几行都相同时
   * 取仍在原来行号上的那一行，没有就是 ambiguous。其余格子全是空的，认不出来，算 missing。
   * - 公式不看：上面插一行，下面每一行公式里的行号都会跟着变。原来是公式、现在不是的，或反过来，算不同；
   * - 只差一格也算 missing，哪怕行号没变：原来那一行被删掉以后，补上来的下一行多半日期、部门都一样，
   *   放宽就会写到它身上；
   * - 原来行号上的那一行优先，所以可以先只读那几行，有找不到的再读整张表给一次。
   * 一次读回来的 lines 用同一个数组反复查，不要每查一行就拼一个新的，也不要再改里面的内容。
   */
  locate(
    lines: readonly GridLine[],
    wanted: GridLine["rowId"],
    mark: string,
    changing: ReadonlySet<string>,
  ): { state: "found"; index: number; moved: boolean } | { state: "missing" | "ambiguous" };
}

interface GridColumn {
  id: string;
  name: string;
}

/** 表头上面的几行写成文字；rows 从第 1 行开始，leading 是 split 给的下标。 */
export function leadingLines(
  rows: readonly (readonly string[])[],
  leading: readonly number[],
): Array<{ row: number; text: string }> {
  return leading.map((index) => ({
    row: index + 1,
    text: rows[index]!.map((cell) => cell.trim())
      .filter(Boolean)
      .join(" | "),
  }));
}

/** 显示的只有一个数。日期有几段数字，百分数的原值差 100 倍，都不算。 */
const ONE_NUMBER = /^[^\d%％]*\d[\d,]*(?:\.\d+)?[^\d%％]*$/u;

/** GridRow 里的 raw：显示成一个数、存的却不是同一个数时，返回存的那个数。 */
export function rawNumber(shown: string, stored: string | number | null): number | undefined {
  const value = typeof stored === "string" && stored.trim() ? Number(stored) : stored;
  if (typeof value !== "number" || !Number.isFinite(value) || !ONE_NUMBER.test(shown))
    return undefined;
  return Number(shown.replaceAll(",", "")) === value ? undefined : value;
}

/**
 * 一起删掉的几行要插回哪几个位置。分几次退回时有的已经回来了，其余的要按原来的次序插在它们之间：slots[i] 是
 * 第 i 行插在哪一行前面，back 是已经在那里的几行。
 * - start 是原来的位置，按前一行找到的；前一行不在了，就是后一行现在的行号，fromBelow 为 true，往上找；
 * - pending 是这一次要退的，一样的几行先当成别的已经回来了；
 * - sameAt 是这个行号上现在的一行和删掉的哪几行一样，isNext 是不是删之前的后一行。
 */
export function slotsBetween({
  removed,
  start,
  fromBelow,
  pending,
  sameAt,
  isNext,
}: {
  removed: number;
  start: number;
  fromBelow: boolean;
  pending: ReadonlySet<number>;
  sameAt(row: number): readonly number[];
  isNext(row: number): boolean;
}): { slots: number[]; back: ReadonlySet<number> } {
  const backFrom = (withPending: boolean) => {
    const there = new Map<number, number>();
    for (let row = fromBelow ? start - 1 : start; ; row += fromBelow ? -1 : 1) {
      const same = !fromBelow && isNext(row) ? [] : sameAt(row).filter((one) => !there.has(one));
      const index = same.find((one) => !pending.has(one)) ?? (withPending ? same[0] : undefined);
      if (index === undefined) return there;
      there.set(index, row);
    }
  };
  const all = backFrom(true);
  // 前后两行都还在，中间的才是用户自己撤销回来的；不然可能是挨着的另一行，恰好一样。
  const there = !fromBelow && isNext(start + all.size) ? all : backFrom(false);
  const top = Math.min(start, ...there.values());
  const slots = Array.from({ length: removed }, (_, wanted) =>
    Math.max(top, ...[...there].flatMap(([index, row]) => (index < wanted ? [row + 1] : []))),
  );
  return { slots, back: new Set(there.keys()) };
}

/** 写之前，新的行上面和下面已经有几行和它一模一样。 */
export interface AlikeRows {
  above: number;
  below: number;
}

/** 一样的几行里的第几行，从 0 数，和一共几行。 */
interface Nth {
  nth: number;
  of: number;
}

/**
 * 退回加的一行时，在现在一模一样的几行（same，从上到下）里认出自己加的那一行，认不出来时为 null。只凭内容一样
 * 不能删：自己加的可能已经被人删了，剩下的是表里早就有的。selected 只数这一次要退的，all 数当时一起加的。
 */
export function pickAdded<Row>(
  same: readonly Row[],
  { above, below }: AlikeRows,
  { selected, all, isThere }: { selected: Nth; all: Nth; isThere(row: Row): boolean },
): Row | null {
  const extra = same.length - above - below;
  if (extra < selected.of) return null;
  const there = same.find(isThere);
  if (there) return there;
  const mine = [selected, all].find(({ of }) => of === extra);
  return mine ? same[above + mine.nth]! : null;
}

/** 列 id → 这一格的摘要；空格子不在里面。 */
type RowDigests = ReadonlyMap<string, string>;

/** 公式的摘要以它开头；base64url 里没有这个字符。 */
const FORMULA = "=";

function digestsOf(cells: GridCells): RowDigests {
  const digests = new Map<string, string>();
  for (const [columnId, { text, formula }] of Object.entries(cells)) {
    if (!text) continue;
    const digest = createHash("sha256").update(text).digest("base64url").slice(0, 16);
    digests.set(columnId, formula ? FORMULA + digest : digest);
  }
  return digests;
}

function readMark(mark: string): RowDigests {
  return new Map(JSON.parse(mark) as [string, string][]);
}

const writeMark = (digests: Array<[string, string]>) =>
  JSON.stringify(digests.sort(([left], [right]) => (left < right ? -1 : 1)));

const isFormula = (digest: string | undefined) => digest?.startsWith(FORMULA) ?? false;

/** 要改的几列以外都相同。 */
function sameRest(then: RowDigests, now: RowDigests, changing: ReadonlySet<string>): boolean {
  for (const columnId of new Set([...then.keys(), ...now.keys()])) {
    if (changing.has(columnId)) continue;
    const [before, after] = [then.get(columnId), now.get(columnId)];
    if (before !== after && !(isFormula(before) && isFormula(after))) return false;
  }
  return true;
}

/** 上面插过行时，每一处都要在整张表里重新找；按内容排好，不必每一处都比两万行。 */
class LineIndex {
  private readonly rows: RowDigests[];
  private readonly positions: Map<string, number>;
  /** 列 id 加摘要 → 有哪几行。 */
  private readonly holders = new Map<string, number[]>();

  constructor(lines: readonly GridLine[]) {
    this.rows = lines.map(({ cells }) => digestsOf(cells));
    this.positions = new Map(lines.map(({ rowId }, index) => [rowId, index]));
    for (const [index, row] of this.rows.entries())
      for (const [columnId, digest] of row) {
        const key = holderKey(columnId, digest);
        const holders = this.holders.get(key);
        if (holders) holders.push(index);
        else this.holders.set(key, [index]);
      }
  }

  at(rowId: string): number | undefined {
    return this.positions.get(rowId);
  }

  isSame(index: number, then: RowDigests, changing: ReadonlySet<string>): boolean {
    return sameRest(then, this.rows[index]!, changing);
  }

  /** 至少有一格相同的行，从最少见的那一格找起。 */
  candidates(evidence: readonly (readonly [string, string])[]): readonly number[] {
    const holders = evidence.map(
      ([columnId, digest]) => this.holders.get(holderKey(columnId, digest)) ?? [],
    );
    return holders.reduce((fewest, next) => (next.length < fewest.length ? next : fewest));
  }
}

const holderKey = (columnId: string, digest: string) => `${digest} ${columnId}`;

const indexes = new WeakMap<readonly GridLine[], LineIndex>();

function indexOf(lines: readonly GridLine[]): LineIndex {
  const existing = indexes.get(lines);
  if (existing) return existing;
  const index = new LineIndex(lines);
  indexes.set(lines, index);
  return index;
}

/** 能用来认行的格子：不是要改的，也不是公式。 */
const evidenceIn = (then: RowDigests, changing: ReadonlySet<string>) =>
  [...then].filter(([columnId, digest]) => !changing.has(columnId) && !isFormula(digest));

/** 除了要改的几列都相同的行；没有能用来认的格子时一行都没有。 */
function sameLines(index: LineIndex, then: RowDigests, changing: ReadonlySet<string>): number[] {
  const evidence = evidenceIn(then, changing);
  if (evidence.length === 0) return [];
  return index.candidates(evidence).filter((candidate) => index.isSame(candidate, then, changing));
}

/** 只有数字、标点和年月日时分秒：日期、金额、编号，看不出是哪一行。 */
const UNTELLING = /^[\d\s.,:/\-+%()¥￥$年月日时分秒]*$/u;

/** 挑列时只看前面这些列，名字不会放在很后面。 */
const NAME_COLUMNS = 12;
/** 平均比这还长的是说明、备注，不是名字。 */
const NAME_LENGTH = 20;

/**
 * 给人看的行名用哪几列，返回列号，交给 rowNameOf。整张表都用同样的列，用户才能照着核对：从左到右第一个
 * 几乎不重复的文字列；一列分不清时，用连起来最不重复的两列。sample 是最前面几十行数据，每次都要给同样的
 * 一段，否则同一行会有两个名字。
 */
export function nameColumns(sample: readonly (readonly string[])[]): number[] {
  if (sample.length < 2) return [];
  const usable: number[] = [];
  const telling = new Set<number>();
  for (let at = 0; at < NAME_COLUMNS; at++) {
    const texts = sample.flatMap((row) => row[at]?.trim() || []);
    const length = texts.reduce((sum, text) => sum + text.length, 0);
    if (texts.length * 2 <= sample.length || length > texts.length * NAME_LENGTH) continue;
    usable.push(at);
    if (texts.filter((text) => !UNTELLING.test(text)).length * 2 > texts.length) telling.add(at);
  }
  const distinct = (columns: readonly number[]) =>
    new Set(sample.map((row) => columns.map((at) => row[at]?.trim() ?? "").join("\n"))).size;
  const single = usable.find((at) => telling.has(at) && distinct([at]) >= sample.length * 0.9);
  if (single !== undefined) return [single];
  let [best, most]: [number[], number] = [[], 0];
  const consider = (columns: number[]) => {
    if (telling.size > 0 && !columns.some((at) => telling.has(at))) return;
    const count = distinct(columns);
    if (count > most) [best, most] = [columns, count];
  };
  for (const at of usable) consider([at]);
  for (const [index, left] of usable.entries())
    for (const right of usable.slice(index + 1)) consider([left, right]);
  return best;
}

/**
 * 给人看的行名。没有给出用哪几列，或这一行那几格是空的（例如合计），用第一个写了字的格子；它前面那格是
 * 日期或编号的一起带上，值班表里部门会重复。
 */
export function rowNameOf(texts: readonly string[], columns: readonly number[] = []): string {
  const named = columns.flatMap((at) => texts[at]?.trim() || []);
  if (named.length > 0) return named.join(" ");
  const filled = texts.map((text) => text.trim()).filter(Boolean);
  const telling = filled.find((text) => !UNTELLING.test(text));
  return [...new Set([filled[0], telling])].filter(Boolean).join(" ");
}

/** 公式里的单元格引用；引号里的是文字，不算。前一段是工作表的名字，写了的不是这张表。 */
const REFERENCE =
  /"[^"]*"|(!?)(?<![\w$])(\$?[A-Z]{1,3}\$?)(\d+)(?::(\$?[A-Z]{1,3}\$?)(\d+))?(?![\w(])/giu;

/**
 * 新的行加在 last 下面以后，row 这一行的合计算不算得进去：范围到 last 的由 extendRanges 扩大，本来就跨过
 * last 的平台自己会变。只用到这一行自己的格子时（例如合计的平均价）也算得进去。
 */
export function countsNewRows(formula: string, row: number, last: number): boolean {
  let isOwnRow = true;
  for (const [, sheet, , from, , to] of formula.matchAll(REFERENCE)) {
    if (from === undefined) continue;
    if (!sheet && to !== undefined && Number(from) <= last && Number(to) >= last) return true;
    isOwnRow &&= !sheet && Number(from) === row && Number(to ?? from) === row;
  }
  return isOwnRow;
}

/** 合计上面加了行：公式里正好到 last 那一行为止的范围，改成到 to 为止。没有这样的范围时为 null。 */
export function extendRanges(formula: string, last: number, to: number): string | null {
  const extended = formula.replace(
    REFERENCE,
    (whole, sheet: string, left: string, from: string, right?: string, end?: string) =>
      right === undefined || sheet || Number(end) !== last ? whole : `${left}${from}:${right}${to}`,
  );
  return extended === formula ? null : extended;
}

export const gridRowRules: GridRowRules = {
  split(rows, merges) {
    const width = rows.reduce((widest, row) => Math.max(widest, row.length), 0);
    const names = Array.from({ length: width }, () => "");
    // 资料库整理时先去掉看不见的字符和空行，合并区域跟着换算。
    const cleaned = rows.map((row) => row.map(cleanText));
    const kept: number[] = [];
    /** 到这一行为止有几行有内容。 */
    const filledUpTo = cleaned.map((row, index) => {
      if (row.some((cell) => cell.trim())) kept.push(index);
      return kept.length;
    });
    const shape = shapeTable(
      kept.map((index) => cleaned[index]!),
      merges.flatMap(({ top, bottom, left, right }) => {
        const from = (filledUpTo[top] ?? 0) - 1;
        // 左上角那一行是空的，合并区域里就没有值可补。
        if (kept[from] !== top) return [];
        const to = filledUpTo[Math.min(bottom, rows.length - 1)]! - 1;
        return [{ top: from, bottom: to, left, right: Math.min(right, width - 1) }];
      }),
    );
    const leading = shape?.leading.map((index) => kept[index]!) ?? [];
    if (!shape || shape.labels.length === 0) return { header: null, names, body: [], leading };
    for (const [offset, label] of shape.labels.entries()) names[shape.firstColumn + offset] = label;
    return {
      header: kept[shape.header]!,
      names,
      body: shape.rows.map(({ index }) => kept[index]!),
      leading,
    };
  },

  locateColumn(columns, wanted) {
    if (!wanted.name) {
      const column = columns.find(({ id }) => id === wanted.id);
      return column && !column.name ? column.id : null;
    }
    const named = columns.filter(({ name }) => name === wanted.name);
    return named.length === 1 ? named[0]!.id : null;
  },

  mark: (cells) => writeMark([...digestsOf(cells)]),

  sameCell: (mark, columnId, cells) =>
    readMark(mark).get(columnId) === digestsOf(cells).get(columnId),

  written: (before, after, columns) =>
    writeMark([
      ...[...readMark(before)].filter(([columnId]) => !columns.has(columnId)),
      ...[...readMark(after)].filter(([columnId]) => columns.has(columnId)),
    ]),

  alike: (lines, mark) => sameLines(indexOf(lines), readMark(mark), new Set()),

  locate(lines, wanted, mark, changing) {
    const then = readMark(mark);
    const index = indexOf(lines);
    const original = index.at(wanted);
    if (
      original !== undefined &&
      evidenceIn(then, changing).length > 0 &&
      index.isSame(original, then, changing)
    )
      return { state: "found", index: original, moved: false };
    const matches = sameLines(index, then, changing);
    if (matches.length > 1) return { state: "ambiguous" };
    return matches.length === 1
      ? { state: "found", index: matches[0]!, moved: true }
      : { state: "missing" };
  },
};
