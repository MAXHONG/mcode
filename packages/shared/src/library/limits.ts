import type { LibraryFileFormat } from "./contract.js";

const FORMAT_BY_EXTENSION: Readonly<Record<string, LibraryFileFormat>> = {
  md: "markdown",
  markdown: "markdown",
  txt: "text",
  text: "text",
  html: "html",
  htm: "html",
  csv: "csv",
  tsv: "csv",
  docx: "docx",
  xlsx: "xlsx",
  xlsm: "xlsx",
  pdf: "pdf",
};

/** 老版本 Office 格式：能识别，但要用户另存为新格式。 */
const LEGACY_EXTENSIONS: ReadonlySet<string> = new Set(["doc", "xls", "ppt", "wps", "et"]);

export const LIBRARY_LIMITS = {
  /** 单个 Word、Excel、PDF 文件上限。 */
  maxFileBytes: 100 * 1024 * 1024,
  /** 单个文本类文件上限。 */
  maxTextFileBytes: 20 * 1024 * 1024,
  maxFilesPerImport: 200,
  uploadChunkBytes: 384 * 1024,
  maxQuestionChars: 4_000,
  maxQueryChars: 200,
  maxRuleChars: 500,
  maxRules: 200,
  maxPointChars: 2_000,
  maxTitleChars: 200,
  maxSummaryChars: 2_000,
  maxKeywords: 20,
} as const;

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? fileName.slice(dot + 1).toLowerCase() : "";
}

/** 按扩展名判断格式；真正的格式仍由解析器核对文件头。 */
export function libraryFormatOf(fileName: string): LibraryFileFormat | null {
  return FORMAT_BY_EXTENSION[extensionOf(fileName)] ?? null;
}

export function isLegacyLibraryFile(fileName: string): boolean {
  return LEGACY_EXTENSIONS.has(extensionOf(fileName));
}

/** 供文件选择框使用的 accept 列表。 */
export const LIBRARY_FILE_ACCEPT = Object.keys(FORMAT_BY_EXTENSION)
  .map((extension) => `.${extension}`)
  .join(",");
