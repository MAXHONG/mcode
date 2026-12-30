import { LIBRARY_LIMITS, libraryFormatOf } from "@mcode/shared/library";
import type { DocumentFormat } from "./contract.js";

const TEXT_FORMATS: ReadonlySet<DocumentFormat> = new Set(["markdown", "text", "html", "csv"]);

/** 按扩展名判断资料库能不能读这个文件；读不了的返回 null，列目录时标成 unreadable。 */
export function documentFormatOf(fileName: string): DocumentFormat | null {
  return libraryFormatOf(fileName);
}

/** 单个文件的上限。更大的资料库不收，打开时直接抛 document-too-large，不用下载。 */
export function maxDocumentBytes(format: DocumentFormat): number {
  return TEXT_FORMATS.has(format) ? LIBRARY_LIMITS.maxTextFileBytes : LIBRARY_LIMITS.maxFileBytes;
}
