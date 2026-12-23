import { ConnectorError, LIBRARY_LIMITS, type LibraryFileFormat } from "@mcode/shared";
import type { ConnectorDocumentRef } from "../connectors/driver.js";
import { downloadAttachment } from "../connectors/driverKit.js";
import type { RemoteContent, RemoteFacts, RemoteOpenOptions } from "../library/remote.js";
import type { NodeReader } from "./nodeReader.js";
import { nodeVersion, readableFormat } from "./nodes.js";
import { isObject, type JsonObject, requireId, requireText } from "./shape.js";
import { readWorkbook } from "./sheetReader.js";
import { readTables } from "./tableReader.js";
import type { CallTool } from "./toolCaller.js";
import type { CallOptions } from "./toolClient.js";

const DOWNLOAD_TIMEOUT_MS = 120_000;

interface OpenerDependencies {
  call: CallTool;
  nodes: NodeReader;
  fetch: typeof fetch;
}

/**
 * 读一篇的正文。先记下修改时间再读内容：反过来的话，读取期间的改动会被当成已经读过。
 */
export async function openDocument(
  dependencies: OpenerDependencies,
  document: ConnectorDocumentRef,
  { knownVersion, purpose, signal }: RemoteOpenOptions,
): Promise<RemoteContent> {
  const { call, nodes } = dependencies;
  // 列目录时已经知道读不了，不必再问平台。
  if (!readableFormat(document.remoteType)) throw new ConnectorError("document-unsupported");
  const options: CallOptions = {
    priority: purpose === "read" ? "background" : "interactive",
    signal,
  };
  const node = await nodes.read(document.remoteId, options);
  const facts: RemoteFacts = {
    version: nodeVersion(node),
    modifiedAt: node.updatedAt,
    title: node.title,
  };
  if (facts.version === knownVersion) return { ...facts, kind: "not-modified" };
  switch (node.extension) {
    case "adoc":
      return { ...facts, ...(await readText(call, node.id, options)) };
    case "axls":
      return { ...facts, kind: "sheets", sheets: await readWorkbook(call, node.id, options) };
    case "able": {
      const { sheets, unread } = await readTables(call, node.id, options);
      return { ...facts, kind: "sheets", sheets, ...(unread > 0 ? { unreadParts: unread } : {}) };
    }
  }
  const format = node.folder ? null : readableFormat(node.extension);
  if (!format) throw new ConnectorError("document-unsupported");
  return { ...facts, ...(await readFile(dependencies, node.id, format, options)) };
}

async function readText(call: CallTool, nodeId: string, options: CallOptions) {
  const body = await call("doc", "get_document_content", { nodeId, format: "markdown" }, options);
  let images = 0;
  // 图片地址带临时签名，每次读都不一样；去掉后，正文没变时才能认出来没变。
  const text = requireText(body, "markdown").replace(MARKDOWN_IMAGE, (_, start, address) => {
    images++;
    return `${start}${address}`;
  });
  return {
    kind: "text",
    format: "markdown",
    text,
    ...(images > 0 ? { unreadParts: images } : {}),
  } as const;
}

const MARKDOWN_IMAGE = /(!\[[^\]\n]*\]\()([^\s)?#]+)(?:[?#][^\s)]*)?/gu;

async function readFile(
  { call, fetch: fetchImpl }: OpenerDependencies,
  nodeId: string,
  format: LibraryFileFormat,
  options: CallOptions,
) {
  const maxBytes = LIBRARY_LIMITS.maxFileBytes;
  const file = await call("doc", "download_file", { nodeId }, options);
  if (typeof file.fileSize === "number" && file.fileSize > maxBytes) {
    throw new ConnectorError("document-too-large");
  }
  const url = requireId(file, "resourceUrl");
  const bytes = await downloadAttachment(withSignedHeaders(fetchImpl, url, file), url, {
    signal: options.signal,
    timeoutMs: DOWNLOAD_TIMEOUT_MS,
    maxBytes,
  });
  return { kind: "file", format, bytes } as const;
}

/** 有的下载地址把签名放在请求头里。只发给给出的那个地址，跳转到别处时不带。 */
function withSignedHeaders(
  fetchImpl: typeof fetch,
  url: string,
  { headers }: JsonObject,
): typeof fetch {
  const signed = isObject(headers)
    ? Object.entries(headers).filter((entry): entry is [string, string] => isHeader(entry))
    : [];
  if (signed.length === 0) return fetchImpl;
  return (target, init) =>
    fetchImpl(target, String(target) === url ? { ...init, headers: signed } : init);
}

/** 名字或内容不合规的请求头会让请求直接抛错，跳过它。 */
function isHeader([name, value]: [string, unknown]): boolean {
  return (
    /^[\w!#$%&'*+.^`|~-]+$/u.test(name) &&
    typeof value === "string" &&
    /^[\t\x20-\x7e]*$/u.test(value)
  );
}
