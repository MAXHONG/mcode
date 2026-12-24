import { type LibraryDocument, type LibrarySourceState, parseLibraryDate } from "@mcode/shared";
import type { LibraryCatalog, LibraryScope } from "#src/library/catalog.js";
import { withAbort } from "./abort.js";
import { type EntryList, localDate, oneLine } from "./resultText.js";
import type { SourceDocument, SourceRegistry } from "./sourceRegistry.js";

export interface AnswerToolContext {
  catalog: LibraryCatalog;
  registry: SourceRegistry;
  /** 一次结果的篇幅上限（字符）。 */
  maxChars: number;
  signal: AbortSignal;
}

/** 参数问题：说明写给模型看，让它改正后重试。 */
export class ToolInputError extends Error {}

/** 每次结果的四分之三留给条目，其余写数量、翻页说明和表头。 */
export const entryRoom = (maxChars: number) => Math.floor(maxChars * 0.75);
export const noteRoom = (maxChars: number) => Math.floor(maxChars * 0.06);

export function compose(notes: readonly string[], entries: EntryList): string {
  return [...notes, ...(entries.count > 0 ? [entries.toString()] : [])].join("\n");
}

export function dateRange(input: {
  from?: string;
  to?: string;
}): Pick<LibraryScope, "from" | "to"> {
  const from = parseLibraryDate(input.from)?.from ?? null;
  const to = parseLibraryDate(input.to)?.to ?? null;
  if (from && to && from > to) throw new ToolInputError("from 不能晚于 to。");
  return { from, to };
}

export function scopeOf(
  input: { from?: string; to?: string; department?: string; document_ids?: string[] },
  registry: SourceRegistry,
): LibraryScope {
  return {
    ...dateRange(input),
    department: input.department ? departmentOf(input.department) : null,
    ...(input.document_ids?.length
      ? { documentIds: input.document_ids.map((label) => documentOf(label, registry).id) }
      : {}),
  };
}

/** “运营部”也要能查到写成“运营”“运营中心”的；结果里会列出实际有哪些写法，由模型判断。 */
export function departmentOf(name: string): string {
  const stem = name.replace(/(?:部门|部)$/u, "");
  return stem.length >= 2 ? stem : name;
}

export const withoutBrackets = (label: string) => label.replace(/^[[【\s]+|[\]】\s]+$/gu, "");

export function documentOf(label: string, registry: SourceRegistry): SourceDocument {
  const document = registry.documentByLabel(withoutBrackets(label));
  if (!document)
    throw new ToolInputError(
      "没有这个文档编号。只能用工具结果里出现过的编号（例如 D1），可以先用 find_documents 查。",
    );
  return document;
}

const STATE_NOTES: Readonly<Record<LibrarySourceState, string>> = {
  current: "",
  changed: "（原文有更新，还没重新整理）",
  missing: "（找不到原文）",
  "no-access": "（现在读不到）",
  detached: "（已停止同步，内容可能不是最新的）",
};

export function titleOf(document: SourceDocument, registry: SourceRegistry): string {
  return `${registry.documentLabel(document)}《${oneLine(document.title)}》${STATE_NOTES[document.sourceState]}`;
}

/** 导出的文件只知道文件时间；在线文档的修改时间由平台给出。 */
export function modifiedText(document: LibraryDocument): string {
  const label = document.sourceKind === "connector" ? "更新于" : "导出日期";
  return `${label} ${localDate(document.sourceModifiedAt)}`;
}

export async function loadDocument(
  id: string,
  { catalog, registry, signal }: AnswerToolContext,
): Promise<SourceDocument | null> {
  return registry.document(id) ?? (await withAbort(catalog.getDocument(id), signal));
}
