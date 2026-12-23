import type { LibraryIssueCode } from "@mcode/shared";
import type { LibraryParseSource, ParsedDocument } from "./contract.js";

/** 解析线程一次只处理一个请求；取消和超时直接终止线程，不发消息。 */
export interface ParseRequest {
  id: number;
  source: LibraryParseSource;
  unreadParts: number;
}

export type ParseReply =
  | { id: number; document: ParsedDocument }
  | { id: number; code: LibraryIssueCode; detail?: string };

export interface ParseWorkerData {
  /** pdf.js 字形映射目录；缺省为线程文件旁边的 pdfjs/cmaps，直接跑源码时由调用方指定。 */
  cmapUrl?: string;
}
