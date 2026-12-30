import type { WirePage } from "./wire.js";

export interface WireSourceCandidate {
  remoteId: string;
  kind: "library" | "folder" | "document";
  name: string;
  url: string | null;
  detail: string | null;
  /** remoteId 只在这个账号里有意义，例如“我的文档”：别的账号有相同的 id 也不是同一处。 */
  personal?: true;
}

export interface WireDocumentItem {
  remoteId: string;
  remoteType: string;
  title: string;
  url: string | null;
  format: string;
  version: string;
  modifiedAt: number;
  sizeBytes?: number;
  path: string;
  unreadable?: true;
}

export interface WireDocumentRef {
  remoteId: string;
  remoteType: string;
}

export interface WireDocumentCheck {
  remoteId: string;
  state: "present" | "removed" | "no-access";
  restricted?: boolean;
}

interface WireFacts {
  version: string;
  modifiedAt: number;
  title?: string;
  unreadParts?: number;
}

export interface WireSheet {
  name: string;
  columns?: string[];
  rows: string[][];
  rowNumbers?: number[];
  merges?: Array<{ top: number; bottom: number; left: number; right: number }>;
  hiddenRows?: number[];
  hidden?: boolean;
  truncated: boolean;
}

export type WireDocumentContent = WireFacts &
  (
    | { kind: "not-modified" }
    | { kind: "text"; format: "markdown" | "html" | "text"; text: string }
    | { kind: "sheets"; sheets: WireSheet[] }
    /** path 相对私有目录；Mcode 读完就删。 */
    | { kind: "file"; format: string; path: string }
  );

export interface DocumentMethods {
  "documents/listSources"(params: { cursor: string | null }): WirePage<WireSourceCandidate>;
  "documents/resolveLink"(params: { url: string }): WireSourceCandidate;
  "documents/list"(params: {
    source: { remoteId: string };
    cursor: string | null;
  }): WirePage<WireDocumentItem>;
  "documents/verify"(params: { documents: WireDocumentRef[] }): { items: WireDocumentCheck[] };
  "documents/open"(params: {
    document: WireDocumentRef;
    knownVersion: string | null;
    purpose: "view" | "answer" | "read";
  }): WireDocumentContent;
  "documents/search"(params: { terms: string[]; limit: number }): { remoteIds: string[] };
}
