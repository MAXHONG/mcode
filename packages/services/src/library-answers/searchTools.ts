import type { LibraryDocument } from "@mcode/shared";
import { withAbort } from "./abort.js";
import { clipText, dateText, EntryList, excerptAround, localDate, oneLine } from "./resultText.js";
import {
  type AnswerToolContext,
  compose,
  dateRange,
  entryRoom,
  loadDocument,
  noteRoom,
  scopeOf,
  titleOf,
} from "./toolContext.js";
import type { AnswerToolInput } from "./toolSchemas.js";

const POINT_LIMIT = 60;
const DOCUMENT_LIMIT = 30;
const HIT_LIMIT = 40;
const HIT_CHARS = 800;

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
    ...(result.undated > 0
      ? [
          `另有 ${result.undated} 条命中关键词但没有日期，没有算进日期范围；去掉 from 和 to 再查可以看到。`,
        ]
      : []),
    ...(result.noDepartment > 0
      ? [
          `另有 ${result.noDepartment} 条符合其他条件但没有写部门，没有算进去；去掉 department 再查可以看到。`,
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
      ...(input.department ? { department: input.department } : {}),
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
        `导出日期 ${localDate(document.sourceModifiedAt)}`,
        `格式 ${document.format}`,
        `要点 ${document.pointCount} 条`,
      ].join("｜"),
      ...(document.summary ? [clipText(oneLine(document.summary), 300)] : []),
      ...document.matches.slice(0, 3).map((match) => `命中：${clipText(oneLine(match.text), 160)}`),
    ];
    if (!entries.add(lines.join("\n"), () => registry.documentLabel(document))) break;
  }
  return compose([pageNote("文档", { total: result.total, start, shown: entries.count })], entries);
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
  for (const hit of result.hits) {
    const document = await loadDocument(hit.documentId, context);
    if (!document) continue;
    const text = excerptAround(hit.text.trim(), input.terms, HIT_CHARS);
    const head = [
      titleOf(document, registry),
      ...(hit.section ? [oneLine(hit.section)] : []),
      `定位 ${hit.anchor}`,
    ].join("｜");
    const added = entries.add(
      `${head}\n${text}${text.length < hit.text.trim().length ? "…（节选）" : ""}`,
      () =>
        `[${registry.addOriginal(document, { anchor: hit.anchor, section: hit.section, text })}]`,
    );
    if (!added) break;
  }
  const notes = [
    `查了 ${result.scannedIds.length} 份文档的原文，找到 ${result.hits.length} 处${
      entries.count < result.hits.length ? `，下面列出 ${entries.count} 处` : ""
    }。`,
    ...(result.hits.length >= HIT_LIMIT ? ["命中太多，可能没有列全，请缩小范围再查。"] : []),
    ...(result.unreadableIds.length > 0
      ? [
          `有 ${result.unreadableIds.length} 份打不开原文，没有查到：${await titlesOf(result.unreadableIds, context)}。`,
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

function statusText(document: LibraryDocument): string {
  const status = {
    queued: "排队整理中",
    reading: "正在整理",
    ready: "已整理",
    partial: "只整理了一部分",
    failed: "整理失败",
  }[document.status];
  if (document.sourceState === "missing") return `${status}，找不到原文`;
  if (document.sourceState === "changed") return `${status}，原文有更新`;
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
