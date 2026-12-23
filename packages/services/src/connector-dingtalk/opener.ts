import { ConnectorError, LIBRARY_LIMITS, type LibraryFileFormat } from "@mcode/shared";
import type { ConnectorDocumentRef } from "../connectors/driver.js";
import { downloadAttachment } from "../connectors/driverKit.js";
import type { RemoteContent, RemoteFacts, RemoteOpenOptions } from "../library/remote.js";
import type { NodeReader } from "./nodeReader.js";
import { isInconclusive } from "./failures.js";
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
  let unread = await countEmbeds(call, nodeId, options);
  // 图片地址带临时签名，每次读都不一样；去掉后，正文没变时才能认出来没变。
  const text = requireText(body, "markdown").replace(MARKDOWN_IMAGE, (_, start, address) => {
    unread++;
    return `${start}${address}`;
  });
  return {
    kind: "text",
    format: "markdown",
    text,
    ...(unread > 0 ? { unreadParts: unread } : {}),
  } as const;
}

/** 正文里放进来、但读不到内容的东西：附件、内嵌文件、卡片和在线视频。 */
const EMBED_TAGS = ["embed", "card", "onlineVideo", "cangjie-voidblock", "cangjie-voidinline"];

/**
 * 转成 Markdown 后，附件只剩一个链接，卡片和视频什么都不留，单看正文不知道少了东西，
 * 所以另外只取这几种块来数。数不出来时算一处，不能说成读全了。
 */
async function countEmbeds(call: CallTool, nodeId: string, options: CallOptions): Promise<number> {
  const args = { nodeId, format: "jsonml", scope: "tags", tags: EMBED_TAGS.join(",") };
  try {
    const { jsonml } = await call("doc", "get_document_content", args, options);
    if (jsonml === undefined || jsonml === null || jsonml === "") return 0;
    return typeof jsonml === "string" ? countNodes(JSON.parse(jsonml)) : 1;
  } catch (error) {
    if (error instanceof SyntaxError || isInconclusive(error)) return 1;
    throw error;
  }
}

/** ["fragment", {…}, …命中的块]。命中的块里面可能还有别的块，只数最外层。 */
function countNodes(fragment: unknown): number {
  if (!Array.isArray(fragment)) return 1;
  return fragment.slice(1).filter((node) => {
    if (!Array.isArray(node) || !EMBED_TAGS.includes(String(node[0]))) return false;
    // 日程、公式等也用 cangjie 开头的块，只有附件是没读到的内容。
    if (!String(node[0]).startsWith("cangjie-")) return true;
    return isObject(node[1]) && node[1].subType === "attachment";
  }).length;
}

const MARKDOWN_IMAGE = /(!\[[^\]\n]*\]\()([^\s)?#]+)(?:[?#][^\s)]*)?/gu;

async function readFile(
  { call, fetch: fetchImpl }: OpenerDependencies,
  nodeId: string,
  format: LibraryFileFormat,
  options: CallOptions,
) {
  const maxBytes = LIBRARY_LIMITS.maxFileBytes;
  const file = await requestDownload(call, nodeId, options);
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

/** 刚刚还查得到这一篇，这里说没有权限，就是能看但不让下载。 */
async function requestDownload(call: CallTool, nodeId: string, options: CallOptions) {
  try {
    return await call("doc", "download_file", { nodeId }, options);
  } catch (error) {
    if (!(error instanceof ConnectorError) || error.code !== "document-forbidden") throw error;
    throw new ConnectorError("document-restricted", { traceId: error.traceId });
  }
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
