import type { LibraryIssue } from "./contract.js";

/** 查看原文的对外类型。在线文档每次都重新打开，这里的内容不保存。 */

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
  /** 原文没有读全的原因，例如超出上限、有图片；读全了为 null。 */
  unread: LibraryIssue | null;
  section: string | null;
  blocks: LibraryOriginalBlock[];
  hasMoreBefore: boolean;
  hasMoreAfter: boolean;
}
