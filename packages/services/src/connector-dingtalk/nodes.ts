import { ConnectorError, type LibraryFileFormat, libraryFormatOf } from "@mcode/shared";
import type { RemoteItem } from "../library/remote.js";
import {
  isObject,
  type JsonObject,
  optionalText,
  requireId,
  requireObject,
  requireText,
} from "./shape.js";

/** 知识库里的一项：文件夹、在线文档、普通文件或快捷方式。 */
export interface DingtalkNode {
  id: string;
  folder: boolean;
  title: string;
  url: string | null;
  /** 小写、不带点；文件夹为空字符串。 */
  extension: string;
  /** 图片、音视频和压缩包。 */
  media: boolean;
  updatedAt: number;
  /** 平台没说清楚时按有子项处理，多查一次也不漏。 */
  hasChildren: boolean;
  /** 快捷方式指向的节点；只有 get_document_info 会给。 */
  targetId: string | null;
}

const MEDIA_TYPES = new Set(["IMAGE", "VIDEO", "AUDIO", "ARCHIVE"]);

export const SHORTCUT_EXTENSION = "dlink";

/** list_nodes 的一项和 get_document_info 的结果字段相同。 */
export function readNode(value: unknown): DingtalkNode {
  if (!isObject(value)) throw new ConnectorError("platform-changed");
  const { updateTime } = value;
  if (typeof updateTime !== "number" || !Number.isFinite(updateTime)) {
    throw new ConnectorError("platform-changed");
  }
  const folder = isFolder(value);
  const extension = folder ? "" : (optionalText(value, "extension") ?? "").toLowerCase();
  return {
    id: requireId(value, "nodeId"),
    folder,
    title: titleOf(requireText(value, "name"), extension),
    url: dingtalkUrl(value.docUrl),
    extension,
    media: MEDIA_TYPES.has((optionalText(value, "contentType") ?? "").toUpperCase()),
    updatedAt: Math.trunc(updateTime),
    hasChildren: value.hasChildren !== false,
    targetId: readTargetId(value.linkSourceInfo),
  };
}

function readTargetId(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  return requireId(requireObject(value), "nodeId");
}

function isFolder(value: JsonObject): boolean {
  return requireId(value, "nodeType").toLowerCase() === "folder";
}

/** 列目录的名字可能带后缀，单篇查询的名字不带；统一去掉，否则同一篇的标题会来回变。 */
function titleOf(name: string, extension: string): string {
  const suffix = `.${extension}`;
  const trimmed = name.trim();
  return extension && trimmed.toLowerCase().endsWith(suffix)
    ? trimmed.slice(0, -suffix.length)
    : trimmed;
}

/** 链接会给用户点开，只留下钉钉自己的 https 地址。 */
export function dingtalkUrl(value: unknown): string | null {
  if (typeof value !== "string" || !URL.canParse(value)) return null;
  const url = new URL(value);
  const trusted = url.protocol === "https:" && url.hostname.endsWith(".dingtalk.com");
  return trusted && !url.username && !url.password ? url.href : null;
}

const ONLINE_FORMATS: Readonly<Record<string, LibraryFileFormat>> = {
  adoc: "markdown",
  axls: "xlsx",
  able: "xlsx",
};

/** 能读出内容的类型；脑图、白板、演示文稿、老版本 Office 等读不了，返回 null。 */
export function readableFormat(extension: string): LibraryFileFormat | null {
  return ONLINE_FORMATS[extension] ?? libraryFormatOf(`x.${extension}`);
}

/**
 * 列表和打开都用这一个值做版本，不用正文接口的 revision：列目录时拿不到它，
 * 口径不同会让每次打开都被当成“更新了”。
 */
export function nodeVersion(node: DingtalkNode): string {
  return String(node.updatedAt);
}

export function toRemoteItem(node: DingtalkNode, path: string): RemoteItem {
  const format = readableFormat(node.extension);
  return {
    remoteId: node.id,
    // 个别文件没有扩展名；资料库要求类型不能为空，空着会让这一批都登记不上。
    remoteType: node.extension || "file",
    title: node.title,
    url: node.url,
    // 读不了的类型没有对应的格式，这个值只用来占位。
    format: format ?? "text",
    version: nodeVersion(node),
    modifiedAt: node.updatedAt,
    path,
    ...(format ? {} : { unreadable: true }),
  };
}
