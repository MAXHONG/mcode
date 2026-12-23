/**
 * library-shared 对外契约：资料库的文档卡片、要点、口径、设置和问答类型。
 * 规则见 docs/library/2026-12-22-library-spec.md。
 */

export type LibraryFileFormat = "markdown" | "text" | "html" | "csv" | "docx" | "xlsx" | "pdf";

/** 文档来源。以后的钉钉、飞书连接器在这里追加，仍写入同一个资料库。 */
export type LibrarySourceKind = "local-file" | "upload";

export type LibraryDocumentStatus = "queued" | "reading" | "ready" | "partial" | "failed";

export type LibrarySourceState = "current" | "changed" | "missing";

/** 稳定错误码；界面按 code 本地化，不展示内部错误原文。 */
export type LibraryIssueCode =
  | "model-not-selected"
  | "model-unavailable"
  | "model-no-tools"
  | "model-auth"
  | "model-failed"
  | "model-rate-limited"
  | "model-timeout"
  | "invalid-output"
  | "file-not-found"
  | "file-unreadable"
  | "file-too-large"
  | "file-empty"
  | "format-unsupported"
  | "format-legacy"
  | "file-encrypted"
  | "file-corrupt"
  | "needs-ocr"
  | "parse-timeout"
  | "too-long"
  | "content-truncated"
  /** 图片、批注、嵌入对象等读不出文字的部分，或 PDF 里没有文字的页；其余内容正常。 */
  | "parts-unread"
  | "points-unmatched"
  | "not-found"
  | "conflict"
  | "busy"
  | "interrupted"
  | "invalid-request"
  | "too-many-files"
  | "internal";

export interface LibraryIssue {
  code: LibraryIssueCode;
  /** 只放数字、扩展名等不含正文的补充信息。 */
  detail?: string;
}

export interface LibraryModelRef {
  providerId: string;
  modelId: string;
}

export interface LibrarySettings {
  /** 整理文档用的模型；null 表示未指定，不发送。 */
  readerModel: LibraryModelRef | null;
  /** 回答问题用的模型；null 表示和整理文档相同。 */
  answerModel: LibraryModelRef | null;
}

/** 日期以闭区间保存；text 是原文写法或规范写法，用于显示。 */
export interface LibraryDate {
  from: string;
  to: string;
  text: string;
}

export type LibraryCardField =
  | "title"
  | "summary"
  | "docType"
  | "department"
  | "date"
  | "keywords"
  | "sourceUrl";

export interface LibraryDocument {
  id: string;
  sourceKind: LibrarySourceKind;
  /** 本机文件的绝对路径；上传文件为服务器上的存放路径。 */
  sourcePath: string | null;
  /** 钉钉等在线文档链接，只允许 http(s)。 */
  sourceUrl: string | null;
  fileName: string;
  format: LibraryFileFormat;
  sizeBytes: number;
  title: string;
  summary: string;
  docType: string | null;
  department: string | null;
  date: LibraryDate | null;
  keywords: string[];
  /** 用户改过的字段，重新整理时保留。 */
  editedFields: LibraryCardField[];
  starred: boolean;
  status: LibraryDocumentStatus;
  issue: LibraryIssue | null;
  sourceState: LibrarySourceState;
  pointCount: number;
  /** 原文件的修改时间；手动导出的文档据此说明内容截至何时。 */
  sourceModifiedAt: number;
  importedAt: number;
  readAt: number | null;
  updatedAt: number;
  revision: number;
}

export interface LibraryPoint {
  id: string;
  documentId: string;
  text: string;
  date: LibraryDate | null;
  department: string | null;
  /** 章节路径，用“ › ”连接。 */
  section: string | null;
  /** 原文定位符，见 library-parse 契约。 */
  anchor: string | null;
  /** 原文逐字摘录；用户手写的要点没有摘录。 */
  quote: string | null;
  edited: boolean;
}

export interface LibraryRule {
  id: string;
  text: string;
  createdAt: number;
  updatedAt: number;
}

export interface LibraryFacet {
  value: string;
  count: number;
}

export interface LibraryOverview {
  counts: {
    total: number;
    ready: number;
    queued: number;
    reading: number;
    partial: number;
    failed: number;
    changed: number;
    missing: number;
    starred: number;
  };
  queue: {
    state: "idle" | "running" | "paused";
    pauseReason: LibraryIssueCode | null;
    current: { documentId: string; title: string; done: number; total: number } | null;
  };
  departments: LibraryFacet[];
  docTypes: LibraryFacet[];
  rules: LibraryRule[];
  settings: LibrarySettings;
  storageDir: string;
}

export interface LibraryListInput {
  query?: string;
  status?: LibraryDocumentStatus | "attention";
  department?: string;
  docType?: string;
  starredOnly?: boolean;
  limit?: number;
  offset?: number;
}

export interface LibraryMatch {
  text: string;
  section: string | null;
}

export interface LibraryListItem extends LibraryDocument {
  matches: LibraryMatch[];
}

export interface LibraryListResult {
  items: LibraryListItem[];
  total: number;
}

export interface LibraryDocumentDetail {
  document: LibraryDocument;
  points: LibraryPoint[];
}

export interface LibraryImportItem {
  fileName: string;
  documentId: string | null;
  outcome: "added" | "updated" | "unchanged" | "rejected";
  issue: LibraryIssue | null;
}

export interface LibraryImportResult {
  items: LibraryImportItem[];
}

/** 上传按块顺序发送；uploadId 为 null 表示开始，最后一块写完即登记文档。 */
export interface LibraryUploadRequest {
  uploadId: string | null;
  fileName: string;
  totalBytes: number;
  offset: number;
  cancel?: boolean;
}

export interface LibraryUploadResult {
  uploadId: string;
  nextOffset: number;
  completed: LibraryImportItem | null;
}

export interface LibraryDocumentPatch {
  id: string;
  title?: string;
  summary?: string;
  docType?: string | null;
  department?: string | null;
  date?: string | null;
  keywords?: string[];
  sourceUrl?: string | null;
  starred?: boolean;
}

export type LibraryPointEdit =
  | {
      kind: "save";
      documentId: string;
      pointId: string | null;
      text: string;
      date: string | null;
      department: string | null;
    }
  | { kind: "remove"; documentId: string; pointId: string };

export type LibraryRuleEdit =
  | { kind: "save"; ruleId: string | null; text: string }
  | { kind: "remove"; ruleId: string };

export interface LibraryOriginalInput {
  documentId: string;
  /** 不传时从开头返回；传入时返回该位置所在章节的前后文。 */
  anchor?: string | null;
}

export interface LibraryOriginalBlock {
  anchor: string;
  kind: "heading" | "text" | "list" | "table";
  level: number | null;
  text: string;
  /** 是否为请求的定位符所在的段落。 */
  focused: boolean;
}

export interface LibraryOriginalView {
  documentId: string;
  section: string | null;
  blocks: LibraryOriginalBlock[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
}
