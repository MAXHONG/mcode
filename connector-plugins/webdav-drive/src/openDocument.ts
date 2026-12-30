import {
  type ConnectorDocumentContent,
  type ConnectorDocumentRef,
  ConnectorError,
  type ConnectorOpenOptions,
  maxDocumentBytes,
} from "@mcode-dev/connector-sdk";
import type { WebDavClient } from "./client.js";
import { formatOfFile } from "./formats.js";
import { versionOf } from "./items.js";
import { isFolder, nameOf } from "./remotePath.js";

/**
 * 先取版本再下载：下载途中有人改了文件时，记下的版本偏旧，下次会再读一遍，不会漏掉。版本不用
 * 下载时的 ETag 头：有的服务器压缩后会给它加后缀，和列目录时对不上。
 */
export async function openDocument(
  client: WebDavClient,
  { remoteId }: ConnectorDocumentRef,
  { knownVersion, signal }: ConnectorOpenOptions,
): Promise<ConnectorDocumentContent> {
  const title = nameOf(remoteId);
  const format = formatOfFile(title);
  if (format === null || format === "ignored" || isFolder(remoteId))
    throw new ConnectorError("document-unsupported");
  const resource = await client.stat(remoteId, signal);
  // 原来的文件被删掉，又建了一个同名的文件夹。
  if (resource.folder) throw new ConnectorError("document-removed");
  const version = versionOf(resource);
  const facts = { version, modifiedAt: resource.modifiedAt, title };
  if (version === knownVersion) return { ...facts, kind: "not-modified" };
  const maxBytes = maxDocumentBytes(format);
  if ((resource.sizeBytes ?? 0) > maxBytes) throw new ConnectorError("document-too-large");
  const { path } = await client.download(remoteId, maxBytes, signal);
  return { ...facts, kind: "file", format, path };
}
