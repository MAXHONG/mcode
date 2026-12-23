import type { LibraryTableFilter, LibraryTableResult } from "#src/library/catalog.js";
import { withAbort } from "./abort.js";
import { clipText, EntryList, listText, oneLine } from "./resultText.js";
import { MAX_QUOTE_CHARS, type SourceRegistry } from "./sourceRegistry.js";
import {
  type AnswerToolContext,
  compose,
  dateRange,
  documentOf,
  entryRoom,
  modifiedText,
  noteRoom,
  titleOf,
  ToolInputError,
  withoutBrackets,
} from "./toolContext.js";
import type { AnswerToolInput } from "./toolSchemas.js";

const ROW_LIMIT = 100;
/** 行数越少，每个单元格能显示的字越多；周报常把几件事写在一个单元格里。 */
const CELL_CHARS = [
  { rows: 3, chars: 2_000 },
  { rows: 15, chars: 600 },
  { rows: ROW_LIMIT, chars: 200 },
] as const;

type TableFilterInput = NonNullable<AnswerToolInput<"query_table">["filters"]>[number];

export async function readSection(
  input: AnswerToolInput<"read_section">,
  { catalog, registry, maxChars, signal }: AnswerToolContext,
): Promise<string> {
  const section = await withAbort(
    catalog.readSection(
      {
        ...sectionOf(input, registry),
        maxChars: entryRoom(maxChars),
      },
      signal,
    ),
    signal,
  );
  const { document } = section;
  // 编号和缩进要占地方；这里放不下会从同一处重读，所以比向资料库要的篇幅宽一些。
  const entries = new EntryList(maxChars);
  let next = section.nextAnchor;
  for (const { anchor, section: place, text } of section.blocks) {
    const isAdded = quotableParts(text).every((part) => {
      const source = { anchor, section: place, text: part };
      return entries.add(part, () => `[${registry.addOriginal(document, source)}]`);
    });
    if (isAdded) continue;
    next = anchor;
    break;
  }
  const notes = [
    [
      `${titleOf(document, registry)}原文`,
      ...(section.section ? [`章节：${oneLine(section.section)}`] : []),
      modifiedText(document),
    ].join("｜"),
    next
      ? `后面还有内容，继续读：document="${registry.documentLabel(document)}"，at="${next}"。`
      : "已读到末尾。",
    ...(section.incomplete
      ? [
          "这份文档里有读不出的部分（图片、附件、扫描页、批注或超出上限的内容），上面的文字可能不全，回答数量时要说明。",
        ]
      : []),
  ];
  return compose(notes, entries);
}

/** 长列表和大表格是一整段；按行分成摘录放得下的几份，引用后面的内容时才不会显示开头几行。 */
function quotableParts(text: string): string[] {
  const parts: string[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const last = parts.at(-1);
    // 表头不单独成一份，后面跟着的一行再长也放在一起。
    const isHeader = parts.length === 1 && /^\|.*$/u.test(last!);
    if (last !== undefined && (isHeader || last.length + line.length < MAX_QUOTE_CHARS))
      parts[parts.length - 1] = `${last}\n${line}`;
    else parts.push(line);
  }
  return parts;
}

export async function queryTable(
  input: AnswerToolInput<"query_table">,
  { catalog, registry, maxChars, signal }: AnswerToolContext,
): Promise<string> {
  const target = documentOf(input.document, registry);
  const filters = (input.filters ?? []).map(filterOf);
  const result = await withAbort(
    catalog.queryTable(
      {
        documentId: target.id,
        table: input.table ?? null,
        filters,
        groupBy: input.group_by ?? null,
        limit: ROW_LIMIT,
      },
      signal,
    ),
    signal,
  );
  const { document, columns } = result;
  const entries = new EntryList(entryRoom(maxChars));
  const cellChars = CELL_CHARS.find(({ rows }) => result.rows.length <= rows)?.chars ?? 200;
  let clipped = 0;
  const addRow = (prefix: string, row: { anchor: string; cells: string[] }): boolean => {
    const cells = row.cells.map(oneLine);
    const long = cells.filter((cell) => cell.length > cellChars).length;
    const shown = cells.map((cell) =>
      cell.length > cellChars ? `${clipText(cell, cellChars)}…（未显示完）` : cell,
    );
    // 登记的摘录与 Markdown 表格的一行写法一致，以后追问时还能在原文里核对到。
    const place = { anchor: row.anchor, section: result.table, text: cells.join(" | ") };
    const added = entries.add(
      `${prefix}${shown.join(" | ")}`,
      () => `[${registry.addOriginal(document, place)}]`,
    );
    if (added) clipped += long;
    return added;
  };
  const summaries = result.summaryRows.filter((row) => addRow("合计行：", row)).length;
  for (const row of result.rows) if (!addRow("", row)) break;
  const listed = entries.count - summaries;
  const table = registry.addTable(document, result.table, result.rows[0]?.anchor ?? null);
  if (result.truncated) registry.markPartlyRead(document, result.table);
  const others = result.tables.filter((item) => item.name !== result.table);
  const notes = [
    `[${table}] ${titleOf(document, registry)}｜表“${oneLine(result.table)}”：${countText(result)}`,
    ...(filters.length > 0
      ? [
          `条件：${filters
            .map((filter, index) => filterText({ ...filter, column: result.filterColumns[index]! }))
            .join("；")}`,
        ]
      : []),
    ...(result.blank > 0
      ? [
          `另有 ${result.blank} 行没有填写条件要用的日期或数字，不能判断是否符合，没有算进去，回答时要说明。`,
        ]
      : []),
    ...(result.unrecognized > 0
      ? [
          `另有 ${result.unrecognized} 行的日期或数字识别不了（例如没写年份、写着“待定”），没有算进去，回答时要说明。`,
        ]
      : []),
    ...(result.hidden > 0
      ? [`其中 ${result.hidden} 行在原表里是隐藏的，已经算进去，回答时要说明。`]
      : []),
    ...(result.summaryCount > 0
      ? [`表里有 ${result.summaryCount} 行是合计或小计，不是记录，没有算进上面的行数。`]
      : []),
    ...(clipped > 0
      ? [
          `有 ${clipped} 个单元格太长，没有显示完；用 read_section 读那一行的来源编号可以看到全文，仍写着“未显示完”时一次只读一行。`,
        ]
      : []),
    `列：${listText(columns.map(oneLine), " | ", noteRoom(maxChars) * 2)}`,
    ...(result.groups.length > 0
      ? [
          `按“${result.groupColumn}”分组，共 ${result.groups.length} 组：${listText(
            result.groups.map(({ value, count }) => `${oneLine(value) || "（空）"} ${count}`),
            "；",
            noteRoom(maxChars) * 3,
          )}`,
        ]
      : []),
    ...(others.length > 0
      ? [`这份文档的其他表：${otherTables(others, noteRoom(maxChars) * 2)}`]
      : []),
    ...(listed < result.matched ? [`下面列出前 ${listed} 行，要看其余的行请增加筛选条件。`] : []),
  ];
  return compose(notes, entries);
}

/** 没有读全时不能说“以此为准”：模型会把读到的行数当成总数告诉用户。 */
function countText({ rowCount, matched, truncated, incomplete }: LibraryTableResult): string {
  if (truncated)
    return `只读到前面的一部分，在读到的 ${rowCount} 行里符合条件的有 ${matched} 行（程序统计）。这张表没有读全，实际数量可能更多，不能当作总数，回答时必须说明。`;
  const counts = `共 ${rowCount} 行，符合条件 ${matched} 行`;
  return incomplete
    ? `${counts}（程序统计）。这份文档里有读不出的部分（图片、附件或没有读全的表），数量可能不全，回答时要说明。`
    : `${counts}（程序统计，数量以此为准）。`;
}

/** 先保证每张表的名字都在，放得下时再写列名。 */
function otherTables(tables: LibraryTableResult["tables"], max: number): string {
  const names = tables.map(({ name, rowCount }) => `“${oneLine(name)}”（${rowCount} 行）`);
  const detailed = tables.map(
    ({ name, columns, rowCount }) =>
      `“${oneLine(name)}”（${rowCount} 行；列：${columns.map(oneLine).join("、")}）`,
  );
  if (detailed.join("；").length <= max) return detailed.join("；");
  return `${listText(names, "、", max)}。列名放不下，用 table 指定一张表再查可以看到。`;
}

/** 追问时模型只看得到前面答案里的来源编号，不知道文档编号，所以来源编号自己就能定位。 */
function sectionOf(
  { document, at }: AnswerToolInput<"read_section">,
  registry: SourceRegistry,
): { documentId: string; anchor: string | null } {
  const label = at ? withoutBrackets(at).toUpperCase() : "";
  if (/^S\d+$/u.test(label)) {
    const source = registry.source(label);
    if (!source) throw new ToolInputError("没有这个来源编号。只能用工具结果里出现过的编号。");
    const { documentId, section } = source;
    const anchor = source.anchor ?? source.firstRow;
    if (anchor === null && section !== null && source.quotes.length === 0) {
      const table = registry.documentLabel(registry.document(documentId)!);
      throw new ToolInputError(
        `${label} 是整张表，不是某一行。请用 query_table 查：document="${table}"，table="${section}"。`,
      );
    }
    return { documentId, anchor };
  }
  if (!document) throw new ToolInputError("请用 document 写明读哪份文档，例如 D1。");
  return { documentId: documentOf(document, registry).id, anchor: at ?? null };
}

function filterOf(filter: TableFilterInput): LibraryTableFilter {
  const { column, op, value, to } = filter;
  if (op === "not-empty") return { column, op };
  if (op !== "date-range") {
    if (value === undefined) throw new ToolInputError(`筛选“${op}”需要 value。`);
    return { column, op, value };
  }
  const range = dateRange({ from: value, to });
  if ((value && !range.from) || (to && !range.to) || (!range.from && !range.to))
    throw new ToolInputError("date-range 的 value 是开始日期，to 是结束日期，写成 YYYY-MM-DD。");
  return {
    column,
    op,
    ...(range.from ? { value: range.from } : {}),
    ...(range.to ? { to: range.to } : {}),
  };
}

/** 把实际执行的条件写回结果，模型才能发现自己写错了范围。 */
function filterText({ column, op, value, to }: LibraryTableFilter): string {
  if (op === "not-empty") return `“${column}”不为空`;
  if (op === "date-range") return `“${column}”从 ${value ?? "不限"} 到 ${to ?? "不限"}`;
  return `“${column}” ${op} “${value}”`;
}
