import type { LibraryTableFilter } from "#src/library/catalog.js";
import { withAbort } from "./abort.js";
import { clipText, EntryList, localDate, oneLine } from "./resultText.js";
import type { SourceDocument, SourceRegistry } from "./sourceRegistry.js";
import {
  type AnswerToolContext,
  compose,
  dateRange,
  documentOf,
  entryRoom,
  noteRoom,
  titleOf,
  ToolInputError,
  withoutBrackets,
} from "./toolContext.js";
import type { AnswerToolInput } from "./toolSchemas.js";

const ROW_LIMIT = 100;
const CELL_CHARS = 200;

type TableFilterInput = NonNullable<AnswerToolInput<"query_table">["filters"]>[number];

export async function readSection(
  input: AnswerToolInput<"read_section">,
  { catalog, registry, maxChars, signal }: AnswerToolContext,
): Promise<string> {
  const target = documentOf(input.document, registry);
  const section = await withAbort(
    catalog.readSection(
      {
        documentId: target.id,
        anchor: input.at ? anchorOf(input.at, target, registry) : null,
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
    if (!text.trim()) continue;
    const source = { anchor, section: place, text };
    if (entries.add(text, () => `[${registry.addOriginal(document, source)}]`)) continue;
    next = anchor;
    break;
  }
  const notes = [
    [
      `${titleOf(document, registry)}原文`,
      ...(section.section ? [`章节：${oneLine(section.section)}`] : []),
      `导出日期 ${localDate(document.sourceModifiedAt)}`,
    ].join("｜"),
    next
      ? `后面还有内容，继续读：document="${registry.documentLabel(document)}"，at="${next}"。`
      : "已读到末尾。",
  ];
  return compose(notes, entries);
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
  for (const { anchor, cells } of result.rows) {
    // 与 Markdown 表格的一行写法一致，以后追问时还能在原文里核对到。
    const text = cells.map((cell) => clipText(oneLine(cell), CELL_CHARS)).join(" | ");
    const place = { anchor, section: result.table, text };
    if (!entries.add(text, () => `[${registry.addOriginal(document, place)}]`)) break;
  }
  const table = registry.addTable(document, result.table);
  const others = result.tables.filter((item) => item.name !== result.table);
  const notes = [
    `[${table}] ${titleOf(document, registry)}｜表“${oneLine(result.table)}”：共 ${result.rowCount} 行，符合条件 ${result.matched} 行（程序统计，数量以此为准）。`,
    ...(filters.length > 0 ? [`条件：${filters.map(filterText).join("；")}`] : []),
    ...(result.unrecognized > 0
      ? [
          `另有 ${result.unrecognized} 行的日期或数字识别不了（例如没写年份、写着“待定”），没有算进去，回答时要说明。`,
        ]
      : []),
    ...(result.truncated ? ["这张表太大，只读到一部分，实际数量可能更多。"] : []),
    `列：${clipText(columns.map(oneLine).join(" | "), noteRoom(maxChars))}`,
    ...(result.groups.length > 0
      ? [
          `按“${input.group_by}”分组：${clipText(
            result.groups
              .map(({ value, count }) => `${oneLine(value) || "（空）"} ${count}`)
              .join("；"),
            noteRoom(maxChars) * 2,
          )}`,
        ]
      : []),
    ...(others.length > 0
      ? [
          `这份文档的其他表：${clipText(
            others
              .map(
                ({ name, columns: names, rowCount }) =>
                  `“${oneLine(name)}”（${rowCount} 行；列：${names.map(oneLine).join("、")}）`,
              )
              .join("；"),
            noteRoom(maxChars),
          )}`,
        ]
      : []),
    ...(entries.count < result.matched
      ? [`下面列出前 ${entries.count} 行，要看其余的行请增加筛选条件。`]
      : []),
  ];
  return compose(notes, entries);
}

function anchorOf(at: string, target: SourceDocument, registry: SourceRegistry): string | null {
  const label = withoutBrackets(at).toUpperCase();
  if (!/^S\d+$/u.test(label)) return at;
  const source = registry.source(label);
  if (!source) throw new ToolInputError("没有这个来源编号。只能用工具结果里出现过的编号。");
  if (source.documentId !== target.id) {
    const owner = registry.documentLabel(registry.document(source.documentId)!);
    throw new ToolInputError(
      `${label} 在 ${owner} 里，不在 ${registry.documentLabel(target)} 里。`,
    );
  }
  return source.anchor;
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
