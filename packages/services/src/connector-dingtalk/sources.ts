import { ConnectorError } from "@mcode/shared";
import type { ConnectorSourceOffer } from "../connectors/driver.js";
import { dingtalkUrl, type DingtalkNode, readableFormat } from "./nodes.js";
import type { NodeReader } from "./nodeReader.js";
import {
  isObject,
  type JsonObject,
  nextPageCursor,
  optionalText,
  requireId,
  requireList,
} from "./shape.js";
import type { CallTool } from "./toolCaller.js";
import type { CallOptions } from "./toolClient.js";

type SourcePage = { items: ConnectorSourceOffer[]; nextCursor: string | null };

/** 一个来源从哪里开始列。单篇文档没有下级，直接读它自己。 */
export type SourceRoot = { kind: "tree"; args: JsonObject } | { kind: "document"; nodeId: string };

const MY_DOCUMENTS = "my";
const LINK_HOST = "alidocs.dingtalk.com";
/** 两个域名里同一个编号打开的是同一份。 */
const LINK_HOSTS: ReadonlySet<string> = new Set([LINK_HOST, "docs.dingtalk.com"]);
/** 平台没有给知识库名字时（没有授权“知识库列表”）用它。 */
const UNNAMED_LIBRARY = "钉钉知识库";
const PAGE_SIZE = 50;

/** remoteId 是我们自己编的，写在来源登记里；认不出来就当这个来源已经不在了。 */
export function sourceRoot(remoteId: string): SourceRoot {
  if (remoteId === MY_DOCUMENTS) return { kind: "tree", args: {} };
  const [, kind, id] = /^(space|folder|doc):(.+)$/su.exec(remoteId) ?? [];
  if (!kind || !id) throw new ConnectorError("source-not-found");
  if (kind === "doc") return { kind: "document", nodeId: id };
  return { kind: "tree", args: kind === "space" ? { workspaceId: id } : { folderId: id } };
}

const SPACES_CURSOR = "spaces";

/** 只要有文档的登录就能列，不靠“知识库列表”。 */
export const MINE: ConnectorSourceOffer = {
  remoteId: MY_DOCUMENTS,
  kind: "library",
  name: "我的文档",
  url: null,
  detail: null,
  personal: true,
  suggested: true,
};

/** 第一页放“我的文档”和前 50 个知识库；个人空间不在知识库清单里。 */
export async function listSources(
  call: CallTool,
  cursor: string | null,
  options: CallOptions,
): Promise<SourcePage> {
  if (cursor !== null) return listLibraries(call, tokenOf(cursor), options);
  try {
    const { items, nextCursor } = await listLibraries(call, null, options);
    return { items: [MINE, ...items], nextCursor };
  } catch (error) {
    // 没有授权知识库列表时，“我的文档”仍然能选；再往下翻才提示缺少授权。只授权了消息的账号什么都不能选。
    if (!(error instanceof ConnectorError) || error.code !== "permission-missing") throw error;
    if (error.detail === "doc") throw error;
    return { items: [MINE], nextCursor: SPACES_CURSOR };
  }
}

function tokenOf(cursor: string): string | null {
  if (cursor === SPACES_CURSOR) return null;
  if (!cursor.startsWith(`${SPACES_CURSOR}:`)) throw new ConnectorError("invalid-request");
  return cursor.slice(SPACES_CURSOR.length + 1);
}

async function listLibraries(
  call: CallTool,
  token: string | null,
  options: CallOptions,
): Promise<SourcePage> {
  const page = await call(
    "wiki",
    "list_wikiSpaces",
    { pageSize: PAGE_SIZE, ...(token ? { pageToken: token } : {}) },
    options,
  );
  const next = nextPageCursor(page, new Set(token ? [token] : []));
  return {
    items: requireList(page, "wikiSpaces").map((space) => ({
      ...readLibrary(space),
      suggested: true,
    })),
    nextCursor: next && `${SPACES_CURSOR}:${next}`,
  };
}

function readLibrary(value: unknown): ConnectorSourceOffer {
  if (!isObject(value)) throw new ConnectorError("platform-changed");
  return {
    remoteId: `space:${requireId(value, "workspaceId")}`,
    kind: "library",
    name: requireId(value, "name"),
    url: dingtalkUrl(value.spaceUrl),
    detail: optionalText(value, "description"),
  };
}

/** 粘贴的链接：知识库、文件夹或单篇文档。分享短链（/i/p/）官方接口解析不了。 */
export async function resolveLink(
  call: CallTool,
  nodes: NodeReader,
  link: string,
  options: CallOptions,
): Promise<ConnectorSourceOffer> {
  const target = parseLink(link);
  if (target.kind === "library") return resolveLibrary(call, target.id, options);
  const node = await nodes.resolve(target.node, options);
  if (node.folder) return candidate("folder", node);
  if (node.media || !readableFormat(node.extension)) {
    throw new ConnectorError("document-unsupported");
  }
  return candidate("doc", node);
}

function candidate(kind: "folder" | "doc", node: DingtalkNode): ConnectorSourceOffer {
  return {
    remoteId: `${kind}:${node.id}`,
    kind: kind === "folder" ? "folder" : "document",
    name: node.title,
    url: node.url,
    detail: null,
  };
}

/** 是不是钉钉文档的地址；能不能打开还要看 parseLink。 */
export function isDocsLink(link: string): boolean {
  const url = URL.canParse(link.trim()) ? new URL(link.trim()) : null;
  return url?.protocol === "https:" && LINK_HOSTS.has(url.hostname);
}

/** 对外发布的链接，里面不是文档编号，官方接口认不出是哪一篇。 */
export function isPublishedLink(link: string): boolean {
  return isDocsLink(link) && new URL(link.trim()).pathname.startsWith("/i/p/");
}

export function parseLink(
  link: string,
): { kind: "library"; id: string } | { kind: "node"; node: string } {
  if (!isDocsLink(link)) throw unsupported();
  const url = new URL(link.trim());
  const [, kind, id] = /^\/i\/(spaces|nodes)\/([A-Za-z0-9_-]+)(?:\/|$)/u.exec(url.pathname) ?? [];
  if (kind && id) return kind === "spaces" ? { kind: "library", id } : { kind: "node", node: id };
  // 老式的编辑器地址里没有节点 id，平台要求把整段链接当作标识传过去。
  const direct =
    url.pathname.startsWith("/spreadsheetv2/") ||
    (/^\/document\/(?:edit|preview)\b/u.test(url.pathname) && url.searchParams.has("dentryKey"));
  if (!direct) throw unsupported();
  // 平台的说明里只写了这一个域名。
  url.hostname = LINK_HOST;
  return { kind: "node", node: url.href };
}

const unsupported = () => new ConnectorError("link-unsupported");

async function resolveLibrary(
  call: CallTool,
  id: string,
  options: CallOptions,
): Promise<ConnectorSourceOffer> {
  try {
    return readLibrary(await call("wiki", "get_wikiSpace", { workspaceId: id }, options));
  } catch (error) {
    if (!(error instanceof ConnectorError) || error.code !== "permission-missing") throw error;
  }
  // 没有授权知识库列表时只能确认它能打开，拿不到名字。
  await call("doc", "list_nodes", { workspaceId: id, pageSize: 1 }, options);
  return {
    remoteId: `space:${id}`,
    kind: "library",
    name: UNNAMED_LIBRARY,
    url: `https://${LINK_HOST}/i/spaces/${id}/overview`,
    detail: null,
  };
}
