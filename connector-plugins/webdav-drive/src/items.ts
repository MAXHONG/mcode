import { createHash } from "node:crypto";
import type { ConnectorDocumentItem } from "@mcode-dev/connector-sdk";
import type { FolderEntry } from "./client.js";
import { formatOfFile } from "./formats.js";
import type { ResourceFacts } from "./multistatus.js";
import { nameOf, type RemotePath, segmentsOf } from "./remotePath.js";
import { webLink } from "./webLinks.js";

const PATH_SEPARATOR = " / ";
const MAX_VERSION_CHARS = 200;

export const FILE_TYPE = "file";

/** 列目录和打开时必须用同一个口径。没有 etag 的服务器用修改时间加大小代替。 */
export function versionOf({ etag, modifiedAt, sizeBytes }: ResourceFacts): string {
  if (!etag) return `${modifiedAt}-${sizeBytes ?? "unknown"}`;
  return etag.length <= MAX_VERSION_CHARS ? etag : createHash("sha256").update(etag).digest("hex");
}

/** 不登记的文件返回 null。source 是正在列的文件夹，path 从它算起。 */
export function toItem(
  server: string,
  entry: FolderEntry,
  source: RemotePath,
): ConnectorDocumentItem | null {
  const title = nameOf(entry.path);
  const format = formatOfFile(title);
  if (format === "ignored") return null;
  const folders = segmentsOf(entry.path).slice(segmentsOf(source).length, -1);
  return {
    remoteId: entry.path,
    remoteType: FILE_TYPE,
    title,
    url: webLink(server, entry),
    // 读不了的类型没有对应的格式，这个值只用来占位。
    format: format ?? "text",
    version: versionOf(entry),
    modifiedAt: entry.modifiedAt,
    ...(entry.sizeBytes === null ? {} : { sizeBytes: entry.sizeBytes }),
    path: folders.map((segment) => nameOf(`/${segment}`)).join(PATH_SEPARATOR),
    ...(format ? {} : { unreadable: true }),
  };
}
