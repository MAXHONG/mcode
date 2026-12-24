import { ConnectorError } from "@mcode/shared";
import type { ConnectorSourceOffer } from "#src/connectors/driver.js";
import type { CallScope, FeishuApi } from "./apiClient.js";
import { asSourceFailure, isLocalFailure } from "./apiErrors.js";
import { readFactsOf, webUrl } from "./documentFacts.js";
import { driveChildren, readRootFolder } from "./driveFolder.js";
import { isDocumentHost } from "./endpoints.js";
import { labelsOf, plainName } from "./labels.js";
import { formatOf } from "./listing.js";
import {
  encodeSource,
  isReadable,
  type DocumentId,
  type ListedId,
  type SourceId,
} from "./remoteIds.js";
import { MY_LIBRARY, readWikiNode, readWikiSpaces, wikiChildren } from "./wikiNodes.js";

const WIKI_CURSOR = "wiki:";
const DRIVE_CURSOR = "drive";

/** 先列知识库，再列我的空间。“与我共享”平台没有完整清单，只能粘贴链接加入。 */
export async function listSources(
  api: FeishuApi,
  cursor: string | null,
  scope: CallScope,
): Promise<{ items: ConnectorSourceOffer[]; nextCursor: string | null }> {
  if (cursor === DRIVE_CURSOR) return { items: await driveSources(api, scope), nextCursor: null };
  if (cursor !== null && !cursor.startsWith(WIKI_CURSOR))
    throw new ConnectorError("invalid-request");
  let pageToken = cursor?.slice(WIKI_CURSOR.length) ?? null;
  const { brand } = await api.account(scope);
  const { untitled } = labelsOf(brand);
  for (;;) {
    const { spaces, next } = await readWikiSpaces(api, pageToken, scope);
    // 一个知识库都看不到的页也可能有下一页，不能交给界面显示成“没有”。
    if (spaces.length === 0 && next !== null && next !== pageToken) {
      pageToken = next;
      continue;
    }
    const items = spaces.map(
      (space): ConnectorSourceOffer => ({
        remoteId: encodeSource({ kind: "space", spaceId: space.id }),
        kind: "library",
        name: plainName(space.name, untitled),
        url: null,
        detail: space.description,
        suggested: true,
      }),
    );
    return { items, nextCursor: next === null ? DRIVE_CURSOR : WIKI_CURSOR + next };
  }
}

async function driveSources(api: FeishuApi, scope: CallScope): Promise<ConnectorSourceOffer[]> {
  const { brand } = await api.account(scope);
  const labels = labelsOf(brand);
  const root = await readRootFolder(api, scope);
  // 根目录已经包含下面的文件夹：默认同步它，下面的不再推荐，免得同一篇列两遍。每个人的根目录都不同。
  const own = { personal: true, suggested: true } as const;
  const items: ConnectorSourceOffer[] = [
    { ...candidate({ kind: "folder", token: root }, "folder", labels.drive), ...own },
  ];
  if (await hasWikiLibrary(api, scope)) {
    const library = { kind: "space", spaceId: MY_LIBRARY } as const;
    // 每个人的“我的文档库”标识都一样，内容却不同。
    items.push({ ...candidate(library, "library", labels.wikiLibrary), ...own });
  }
  for await (const children of driveChildren(api, root, scope)) {
    for (const child of children) {
      if (child.type !== "folder" || child.shortcut) continue;
      const name = plainName(child.name, labels.untitled);
      const source = candidate({ kind: "folder", token: child.token }, "folder", name);
      items.push({ ...source, url: webUrl(child.url), detail: labels.drive });
    }
  }
  return items;
}

/** 不是每个企业都有“我的文档库”，没有时平台直接报错。 */
async function hasWikiLibrary(api: FeishuApi, scope: CallScope): Promise<boolean> {
  try {
    await wikiChildren(api, MY_LIBRARY, null, scope).next();
    return true;
  } catch (error) {
    if (!isLocalFailure(error)) throw error;
    return false;
  }
}

function candidate(
  source: SourceId,
  kind: ConnectorSourceOffer["kind"],
  name: string,
): ConnectorSourceOffer {
  return { remoteId: encodeSource(source), kind, name, url: null, detail: null };
}

/** 粘贴的链接换成来源。知识库链接里的是节点，要先换成它指向的文档。 */
export async function resolveLink(
  api: FeishuApi,
  link: string,
  scope: CallScope,
): Promise<ConnectorSourceOffer> {
  const { kind, token, url } = parseLink(link);
  if (kind === "doc" || kind === "mindnote" || kind === "slides")
    throw new ConnectorError("document-unsupported");
  try {
    const source = await resolve(api, kind, token, scope);
    return { ...source, url: source.url ?? url };
  } catch (error) {
    throw asSourceFailure(error);
  }
}

async function resolve(
  api: FeishuApi,
  kind: Exclude<LinkKind, UnreadableType>,
  token: string,
  scope: CallScope,
): Promise<ConnectorSourceOffer> {
  const { brand } = await api.account(scope);
  const labels = labelsOf(brand);
  if (kind === "space") return findSpace(api, token, labels.untitled, scope);
  if (kind === "folder") {
    const facts = await readFactsOf(api, { type: "folder", token }, scope);
    const name = plainName(facts.title, labels.untitled);
    return { ...candidate({ kind, token }, "folder", name), url: facts.url };
  }
  if (kind !== "wiki") return resolveDocument(api, { type: kind, token }, labels.untitled, scope);

  const node = await readWikiNode(api, token, scope);
  if (node.hasChildren && !node.shortcut) {
    const source = { kind: "node", spaceId: node.spaceId, nodeToken: node.token } as const;
    const name = plainName(node.title, labels.untitled);
    return { ...candidate(source, "folder", name), detail: labels.withChildren };
  }
  if (!isReadable(node.type)) throw new ConnectorError("document-unsupported");
  const document = { type: node.type, token: node.documentToken };
  return resolveDocument(api, document, labels.untitled, scope);
}

async function resolveDocument(
  api: FeishuApi,
  document: DocumentId,
  untitled: string,
  scope: CallScope,
): Promise<ConnectorSourceOffer> {
  const facts = await readFactsOf(api, document, scope);
  const name = plainName(facts.title, untitled);
  if (!formatOf(document, name)) throw new ConnectorError("document-unsupported");
  return { ...candidate({ kind: "document", document }, "document", name), url: facts.url };
}

/** 单独查一个知识库要另外的权限，从自己能看到的列表里找就够了。 */
async function findSpace(
  api: FeishuApi,
  spaceId: string,
  untitled: string,
  scope: CallScope,
): Promise<ConnectorSourceOffer> {
  let pageToken: string | null = null;
  do {
    const { spaces, next } = await readWikiSpaces(api, pageToken, scope);
    const space = spaces.find(({ id }) => id === spaceId);
    if (space) {
      const source = { kind: "space", spaceId } as const;
      const name = plainName(space.name, untitled);
      return { ...candidate(source, "library", name), detail: space.description };
    }
    pageToken = next === pageToken ? null : next;
  } while (pageToken !== null);
  throw new ConnectorError("document-forbidden");
}

/** 认得出，但没有读取接口的类型。 */
type UnreadableType = Exclude<ListedId["type"], DocumentId["type"]>;
type LinkKind = "wiki" | "space" | "folder" | ListedId["type"];

const LINKS: ReadonlyArray<readonly [RegExp, LinkKind]> = [
  [/^\/wiki\/(?:space|settings)\/([\w-]+)/u, "space"],
  [/^\/wiki\/([\w-]+)/u, "wiki"],
  [/^\/docx\/([\w-]+)/u, "docx"],
  [/^\/(?:sheets|sheet)\/([\w-]+)/u, "sheet"],
  [/^\/(?:base|bitable)\/([\w-]+)/u, "bitable"],
  [/^\/drive\/(?:folder|shr)\/([\w-]+)/u, "folder"],
  [/^\/(?:drive\/)?file\/([\w-]+)/u, "file"],
  [/^\/docs?\/([\w-]+)/u, "doc"],
  [/^\/mindnotes?\/([\w-]+)/u, "mindnote"],
  [/^\/slides\/([\w-]+)/u, "slides"],
];

/** 不联网；不是飞书、Lark 的网址，或网址里没有编号时抛 link-unsupported。 */
export function parseLink(link: string): { kind: LinkKind; token: string; url: string } {
  const address = link.trim();
  const url = URL.canParse(address) ? new URL(address) : null;
  if (!url || url.protocol !== "https:" || !isDocumentHost(url.hostname)) {
    throw new ConnectorError("link-unsupported");
  }
  for (const [pattern, kind] of LINKS) {
    const token = pattern.exec(url.pathname)?.[1];
    if (!token) continue;
    // 链接里的查询参数可能带分享口令之类的内容，不保存。
    return { kind, token, url: url.origin + url.pathname };
  }
  throw new ConnectorError("link-unsupported");
}
