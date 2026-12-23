import { ConnectorError } from "@mcode/shared";
import { platformChanged } from "./payload.js";

/** 能读正文的类型。 */
export type DocumentType = "docx" | "sheet" | "bitable" | "file";

export interface DocumentId {
  type: DocumentType;
  token: string;
}

/** 能登记的文档。旧版文档、思维笔记和幻灯片没有读取接口，只登记标题和链接。 */
export interface ListedId {
  type: DocumentType | "doc" | "mindnote" | "slides";
  token: string;
}

/** 可以整体加入同步的来源。 */
export type SourceId =
  | { kind: "space"; spaceId: string }
  /** 知识库里的一个节点和它下面的所有节点。 */
  | { kind: "node"; spaceId: string; nodeToken: string }
  | { kind: "folder"; token: string }
  | { kind: "document"; document: DocumentId };

const TOKEN = /^[\w-]{1,200}$/u;

export function isReadable(type: string): type is DocumentType {
  return type === "docx" || type === "sheet" || type === "bitable" || type === "file";
}

export function isListed(type: string): type is ListedId["type"] {
  return isReadable(type) || type === "doc" || type === "mindnote" || type === "slides";
}

/** 平台给出的 token 要拼进请求地址，只接受字母、数字、下划线和短横。 */
export function tokenOf(value: unknown): string {
  if (typeof value === "string" && TOKEN.test(value)) return value;
  throw platformChanged();
}

export function encodeDocument({ type, token }: ListedId): string {
  return `${type}:${token}`;
}

export function decodeListed(remoteId: string): ListedId {
  const [type = "", token = "", ...rest] = remoteId.split(":");
  if (!isListed(type) || !TOKEN.test(token) || rest.length > 0) {
    throw new ConnectorError("document-unsupported");
  }
  return { type, token };
}

export function decodeDocument(remoteId: string): DocumentId {
  const { type, token } = decodeListed(remoteId);
  if (!isReadable(type)) throw new ConnectorError("document-unsupported");
  return { type, token };
}

export function encodeSource(source: SourceId): string {
  switch (source.kind) {
    case "space":
      return `space:${source.spaceId}`;
    case "node":
      return `node:${source.spaceId}:${source.nodeToken}`;
    case "folder":
      return `folder:${source.token}`;
    case "document":
      return `document:${encodeDocument(source.document)}`;
  }
}

export function decodeSource(remoteId: string): SourceId {
  const [kind, first = "", second = "", ...rest] = remoteId.split(":");
  const valid = rest.length === 0 && TOKEN.test(first) && (second === "" || TOKEN.test(second));
  if (valid && kind === "space" && !second) return { kind, spaceId: first };
  if (valid && kind === "folder" && !second) return { kind, token: first };
  if (valid && kind === "node" && second) return { kind, spaceId: first, nodeToken: second };
  if (valid && kind === "document" && isReadable(first) && second) {
    return { kind, document: { type: first, token: second } };
  }
  throw new ConnectorError("source-not-found");
}
