import type {
  WireDocumentCheck,
  WireDocumentContent,
  WireDocumentItem,
  WireDocumentRef,
  WireSheet,
  WireSourceCandidate,
} from "@mcode/shared/connector-protocol";
import type { LibraryFileFormat } from "@mcode/shared/library";

/** 资料库能读的格式。 */
export type DocumentFormat = LibraryFileFormat;
export type ConnectorSourceCandidate = WireSourceCandidate;
export type ConnectorDocumentRef = WireDocumentRef;
export type ConnectorDocumentCheck = WireDocumentCheck;
export type ConnectorSheet = WireSheet;

/**
 * 列目录时得到的一篇文档，不含正文。同一篇文档在任何来源里 remoteId 都必须相同；version 必须
 * 和打开时返回的是同一个口径，否则每次打开都会被当成“更新了”。资料库读不了的文件加上
 * unreadable: true，format 写 "text" 占位，只登记标题和链接。
 */
export type ConnectorDocumentItem = Omit<WireDocumentItem, "format"> & { format: DocumentFormat };

type ContentOf<K extends WireDocumentContent["kind"]> = Extract<WireDocumentContent, { kind: K }>;

export type ConnectorDocumentContent =
  | ContentOf<"not-modified">
  | ContentOf<"text">
  | ContentOf<"sheets">
  /** path 相对 context.directory，由 downloadFile 给出；Mcode 读完就删。 */
  | (Omit<ContentOf<"file">, "format"> & { format: DocumentFormat })
  /** 已经在内存里的小文件，辅助库负责写成临时文件。 */
  | (Omit<ContentOf<"file">, "format" | "path"> & { format: DocumentFormat; bytes: Uint8Array });

export interface ConnectorOpenOptions {
  /** 已有的版本；相同时返回 not-modified，省一次正文请求。没有缓存时为 null。 */
  knownVersion: string | null;
  /** view：用户点开原文；answer：回答问题；read：后台整理。 */
  purpose: "view" | "answer" | "read";
  signal: AbortSignal;
}

export interface ConnectorDocuments {
  /** 可以加入同步的知识库、文件夹等，一页一页给，每页最多 200 个。 */
  listSources(
    cursor: string | null,
    signal: AbortSignal,
  ): Promise<{ items: ConnectorSourceCandidate[]; nextCursor: string | null }>;
  /** 用户粘贴的链接。不认识的抛 link-unsupported，没权限抛 document-forbidden。 */
  resolveLink(url: string, signal: AbortSignal): Promise<ConnectorSourceCandidate>;
  /**
   * 从头到尾列一遍来源里的文档，一批一批给。正常结束表示列完整了：Mcode 会把没出现的当作
   * 可能被删除，因此任何一页失败、或者只列了一部分，都必须抛错；内容太多、层级太深而没列完的抛
   * source-incomplete，已经给出的照常登记。
   */
  list(
    source: { remoteId: string },
    signal: AbortSignal,
  ): AsyncIterable<readonly ConnectorDocumentItem[]>;
  /** 逐篇核实没列到的文档；这次核实不了的不要返回。 */
  verify(
    documents: readonly ConnectorDocumentRef[],
    signal: AbortSignal,
  ): Promise<ConnectorDocumentCheck[]>;
  open(
    document: ConnectorDocumentRef,
    options: ConnectorOpenOptions,
  ): Promise<ConnectorDocumentContent>;
  /**
   * 平台自己的搜索，按相关度返回 remoteId。实现了它，plugin.json 的 capabilities.documents 也要写
   * search: true，否则不会被调用。
   */
  search?(terms: readonly string[], limit: number, signal: AbortSignal): Promise<string[]>;
}
