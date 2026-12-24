import type { LibraryDocument } from "@mcode/shared";
import { withAbort } from "./abort.js";
import {
  ASK_TO_AUTHORIZE,
  clipText,
  dateText,
  EntryList,
  listText,
  oneLine,
} from "./resultText.js";
import {
  type AnswerToolContext,
  compose,
  dateRange,
  departmentOf,
  entryRoom,
  loadDocument,
  modifiedText,
  noteRoom,
  scopeOf,
  titleOf,
} from "./toolContext.js";
import type { AnswerToolInput } from "./toolSchemas.js";

const POINT_LIMIT = 60;
const DOCUMENT_LIMIT = 30;
const HIT_LIMIT = 40;
const MAX_PARTLY_LISTED = 10;

export async function findPoints(
  input: AnswerToolInput<"find_points">,
  { catalog, registry, maxChars, signal }: AnswerToolContext,
): Promise<string> {
  const start = input.offset ?? 0;
  const scope = scopeOf(input, registry);
  const result = await withAbort(
    catalog.searchPoints({
      ...scope,
      terms: input.terms ?? [],
      match: input.match ?? "any",
      limit: POINT_LIMIT,
      offset: start,
    }),
    signal,
  );
  const entries = new EntryList(entryRoom(maxChars));
  for (const { point, document } of result.items) {
    const date = point.date
      ? dateText(point.date)
      : document.date
        ? `文档日期 ${dateText(document.date)}`
        : "日期不详";
    const head = [
      date,
      point.department ?? document.department ?? "部门不详",
      titleOf(document, registry),
      ...(point.section ? [oneLine(point.section)] : []),
      ...(point.quote ? [] : ["用户手写，没有原文摘录"]),
    ].join("｜");
    const added = entries.add(
      `${head}\n${oneLine(point.text)}`,
      () => `[${registry.addPoint(document, point)}]`,
    );
    if (!added) break;
  }
  const notes = [
    pageNote("要点", { total: result.total, start, shown: entries.count }),
    ...(result.direct < result.total
      ? [
          `其中 ${result.direct} 条的文字或章节直接命中关键词，排在最前；其余只是所在文档的标题或关键词命中，要逐条判断是否相关。`,
        ]
      : []),
    ...(result.undated > 0
      ? [
          `另有 ${result.undated} 条符合其他条件但没有日期，没有算进日期范围，其中可能也有没写部门的；去掉 from、to 和 department 再查可以看到。`,
        ]
      : []),
    ...(result.noDepartment > 0
      ? [
          `另有 ${result.noDepartment} 条符合其他条件但没有写部门，没有算进去；去掉 department 再查可以看到。`,
        ]
      : []),
    ...(result.departments.length > 1
      ? [
          `部门是按文字包含匹配的，结果里有：${result.departments
            .map(({ value, count }) => `${oneLine(value)} ${count} 条`)
            .join("、")}${
            result.departmentCount > result.departments.length
              ? `，等 ${result.departmentCount} 种写法，其余没有列出`
              : ""
          }。不是同一个部门的不要算。`,
        ]
      : []),
    ...(start === 0 && result.spreadsheets.total > 0
      ? [
          `范围内还有 ${result.spreadsheets.total} 份表格文件，要点只说明表头和行数，每一行的内容要用 query_table 或 search_originals 查：${listText(
            result.spreadsheets.documents.map((document) => titleOf(document, registry)),
            "、",
            noteRoom(maxChars),
          )}${result.spreadsheets.total > result.spreadsheets.documents.length ? "等" : ""}。`,
        ]
      : []),
    ...(result.total === 0
      ? ["可以换同义写法、放宽日期或部门，或用 search_originals 直接在原文里找。"]
      : ["同一事项可能对应多条要点，条数不等于事项数。"]),
  ];
  return compose(notes, entries);
}

export async function findDocuments(
  input: AnswerToolInput<"find_documents">,
  { catalog, registry, maxChars, signal }: AnswerToolContext,
): Promise<string> {
  const start = input.offset ?? 0;
  const { from, to } = dateRange(input);
  const result = await withAbort(
    catalog.listDocuments({
      ...(input.query ? { query: input.query } : {}),
      ...(input.doc_type ? { docType: input.doc_type } : {}),
      ...(input.department ? { department: departmentOf(input.department) } : {}),
      from,
      to,
      limit: DOCUMENT_LIMIT,
      offset: start,
    }),
    signal,
  );
  const entries = new EntryList(entryRoom(maxChars));
  for (const document of result.items) {
    const lines = [
      [
        `《${oneLine(document.title)}》`,
        document.docType ?? "类型不详",
        document.department ?? "部门不详",
        document.date ? dateText(document.date) : "日期不详",
        statusText(document),
        ...placeText(document),
        modifiedText(document),
        `格式 ${document.format}`,
        `要点 ${document.pointCount} 条`,
      ].join("｜"),
      ...(document.summary ? [clipText(oneLine(document.summary), 300)] : []),
      ...document.matches.slice(0, 3).map((match) => `命中：${clipText(oneLine(match.text), 160)}`),
    ];
    if (!entries.add(lines.join("\n"), () => registry.documentLabel(document))) break;
  }
  const refused = result.noAccess - result.unauthorized;
  const notes = [
    pageNote("文档", { total: result.total, start, shown: entries.count }),
    ...(result.unknown > 0
      ? [
          `另有 ${result.unknown} 份符合其他条件，但卡片上没有写日期、部门或类型，没有算进去；去掉相应的条件再查可以看到。`,
        ]
      : []),
    ...(start === 0 && refused > 0
      ? [
          `另有 ${refused} 份在线文档的标题符合，但没有权限读，没有列出，内容也没有算进去。回答时要说明，不能当作没有。`,
        ]
      : []),
    ...(start === 0 && result.unauthorized > 0
      ? [
          `另有 ${result.unauthorized} 份在线文档的标题符合，但用户还没有授权 Mcode 读取，没有列出，内容也没有算进去。${ASK_TO_AUTHORIZE}`,
        ]
      : []),
  ];
  return compose(notes, entries);
}

export async function searchOriginals(
  input: AnswerToolInput<"search_originals">,
  context: AnswerToolContext,
): Promise<string> {
  const { catalog, registry, maxChars, signal } = context;
  const result = await withAbort(
    catalog.searchOriginals({
      ...scopeOf(input, registry),
      terms: input.terms,
      limit: HIT_LIMIT,
      signal,
    }),
    signal,
  );
  const entries = new EntryList(entryRoom(maxChars));
  const listed = new Map<string, number>();
  let isFull = false;
  for (const { documentId, passages, ...place } of result.hits) {
    if (isFull) break;
    const document = await loadDocument(documentId, context);
    if (!document) continue;
    const head = [
      titleOf(document, registry),
      ...(place.section ? [oneLine(place.section)] : []),
      `定位 ${place.anchor}`,
    ].join("｜");
    for (const [index, { text, quote, matches }] of passages.entries()) {
      const body = index === 0 ? `${head}\n${text}` : `同一位置｜${text}`;
      isFull = !entries.add(
        body,
        () => `[${registry.addOriginal(document, { ...place, text: quote })}]`,
      );
      if (isFull) break;
      listed.set(documentId, (listed.get(documentId) ?? 0) + matches);
    }
  }
  const listedIn = (documentId: string) => listed.get(documentId) ?? 0;
  const sum = (values: Iterable<number>) => [...values].reduce((total, value) => total + value, 0);
  const partly: string[] = [];
  for (const { documentId, total } of result.scanned) {
    if (total <= listedIn(documentId)) continue;
    const document = await loadDocument(documentId, context);
    if (document)
      partly.push(`${titleOf(document, registry)}共 ${total} 处、列出 ${listedIn(documentId)} 处`);
  }
  const incompleteIds = result.scanned
    .filter(({ incomplete }) => incomplete)
    .map(({ documentId }) => documentId);
  const notes = [
    `查了 ${result.scanned.length} 份文档的原文，共命中 ${sum(
      result.scanned.map(({ total }) => total),
    )} 处，下面列出 ${sum(listed.values())} 处。一处是命中的一行、一句或表格的一行。`,
    ...(partly.length > 0
      ? [
          `没有列全：${partly.slice(0, MAX_PARTLY_LISTED).join("；")}${
            partly.length > MAX_PARTLY_LISTED ? `；等 ${partly.length} 份` : ""
          }。要数数量时用 document_ids 逐份查，或用 read_section 读完相关章节，不要把列出的处数当成总数。`,
        ]
      : []),
    ...(incompleteIds.length > 0
      ? [
          `有 ${incompleteIds.length} 份的原文里有读不出的部分（图片、附件、扫描页、批注或超出上限的内容），可能漏掉命中，回答数量时要说明：${await titlesOf(incompleteIds, context)}。`,
        ]
      : []),
    ...(result.unreadableIds.length > 0
      ? [
          `有 ${result.unreadableIds.length} 份打不开原文，没有查到：${await titlesOf(result.unreadableIds, context)}。`,
        ]
      : []),
    ...(result.offlineIds.length > 0
      ? [
          `有 ${result.offlineIds.length} 份在线文档现在连不上，没有查到原文：${await titlesOf(result.offlineIds, context)}。只能用已整理的要点回答，并说明没有核对原文，不要反复重试。`,
        ]
      : []),
    ...(result.remaining > 0
      ? [
          `还有 ${result.remaining} 份因数量或时间上限没有查，请用 document_ids、department、from、to 缩小范围后继续。`,
        ]
      : []),
  ];
  return compose(notes, entries);
}

function pageNote(
  kind: "要点" | "文档",
  { total, start, shown }: { total: number; start: number; shown: number },
): string {
  const unit = kind === "要点" ? "条" : "份";
  if (total === 0) return `没有符合条件的${kind}。`;
  if (shown === 0) return `符合条件的${kind}共 ${total} ${unit}，offset=${start} 之后没有内容了。`;
  const rest = total - start - shown;
  return `符合条件的${kind}共 ${total} ${unit}，下面是第 ${start + 1}–${start + shown} ${unit}。${
    rest > 0 ? `还有 ${rest} ${unit}，用 offset=${start + shown} 继续取。` : "已全部取完。"
  }`;
}

/** 在线文档在知识库里的位置，标题相近时靠它区分。 */
function placeText({ remote }: LibraryDocument): string[] {
  const [first] = remote?.locations ?? [];
  if (!first) return [];
  return [
    `位置 ${clipText(oneLine([first.scopeName, first.path].filter(Boolean).join(" / ")), 120)}`,
  ];
}

function statusText(document: LibraryDocument): string {
  const status = {
    listed: "只登记了标题",
    queued: "排队整理中",
    reading: "正在整理",
    ready: "已整理",
    partial: "只整理了一部分",
    failed: "整理失败",
  }[document.status];
  if (document.sourceState === "missing") return `${status}，找不到原文`;
  if (document.sourceState === "changed") return `${status}，原文有更新`;
  if (document.sourceState === "no-access") return `${status}，现在读不到`;
  if (document.sourceState === "detached") return `${status}，已停止同步`;
  return status;
}

async function titlesOf(ids: readonly string[], context: AnswerToolContext): Promise<string> {
  const titles: string[] = [];
  for (const id of ids.slice(0, 10)) {
    const document = await loadDocument(id, context);
    if (document) titles.push(titleOf(document, context.registry));
  }
  return (
    clipText(titles.join("、"), noteRoom(context.maxChars) * 2) + (ids.length > 10 ? "等" : "")
  );
}
