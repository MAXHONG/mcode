import { ConnectorError, libraryFormatOf, type LibraryFileFormat } from "@mcode/shared";
import type { ConnectorLogger } from "#src/connectors/driver.js";
import type { RemoteItem } from "#src/library/remote.js";
import type { CallScope, FeishuApi } from "./apiClient.js";
import { asSourceFailure } from "./apiErrors.js";
import { factsKey, readFacts, type DocumentFacts } from "./documentFacts.js";
import { driveChildren } from "./driveFolder.js";
import { labelsOf, plainName, type FeishuLabels } from "./labels.js";
import {
  decodeSource,
  encodeDocument,
  isListed,
  isReadable,
  type DocumentId,
  type ListedId,
} from "./remoteIds.js";
import { readWikiNode, wikiChildren } from "./wikiNodes.js";

const BATCH = 200;
const PATH_SEPARATOR = " / ";

/** 目录里的一处；类型可能是读不了的。 */
interface Entry {
  type: string;
  token: string;
  path: string;
  shortcut: boolean;
}

/**
 * 列完一个来源。同一篇文档可能通过多个节点或快捷方式出现，只登记一次，并且优先用它本来
 * 所在的位置。标题、链接和版本统一再查一次，和打开正文时同一个口径。
 */
export async function* listDocuments(
  api: FeishuApi,
  remoteId: string,
  scope: CallScope,
  logger: ConnectorLogger,
): AsyncGenerator<RemoteItem[], void, undefined> {
  const { brand } = await api.account(scope);
  const labels = labelsOf(brand);
  const seen = new Set<string>();
  const shortcuts: Listed[] = [];
  const left = { forbidden: 0, removed: 0, unknown: 0 };
  let batch: Listed[] = [];

  const register = async () => {
    const documents = batch;
    batch = [];
    const { found, failed } = await readFacts(
      api,
      documents.map(({ id }) => id),
      scope,
    );
    for (const issue of failed.values()) {
      if (issue === "document-forbidden") left.forbidden++;
      else if (issue === "document-removed") left.removed++;
      else left.unknown++;
    }
    return documents.flatMap(({ id, path }) => {
      const facts = found.get(factsKey(id));
      const item = facts && toItem(id, path, facts, labels);
      return item ? [item] : [];
    });
  };
  const add = (listed: Listed) => {
    const key = encodeDocument(listed.id);
    if (seen.has(key)) return;
    seen.add(key);
    batch.push(listed);
  };

  for await (const entries of eachEntry(api, remoteId, labels, scope)) {
    for (const { type, token, path, shortcut } of entries) {
      if (!isListed(type)) continue;
      const listed = { id: { type, token }, path };
      if (shortcut) shortcuts.push(listed);
      else add(listed);
      if (batch.length === BATCH) yield register();
    }
  }
  for (const listed of shortcuts) {
    add(listed);
    if (batch.length === BATCH) yield register();
  }
  if (batch.length > 0) yield register();
  // 目录里有、却没有权限打开的页面查不到链接和版本，登记不了；留下数量才查得到为什么少了。
  if (left.forbidden + left.removed + left.unknown > 0)
    logger.info("feishu documents left out", left);
}

interface Listed {
  id: ListedId;
  path: string;
}

/** 上传的文件里，这些读不了内容，但标题和链接值得登记；图片、音视频、压缩包等不登记。 */
const TITLE_ONLY_FILE = /\.(?:doc|xls|ppt|pptx|wps|et|dps|xmind|vsd|vsdx|key|pages|numbers)$/iu;

function toItem(
  id: ListedId,
  path: string,
  facts: DocumentFacts,
  labels: FeishuLabels,
): RemoteItem | null {
  const title = plainName(facts.title, labels.untitled);
  const format = isReadable(id.type) ? formatOf({ ...id, type: id.type }, title) : null;
  if (!format && id.type === "file" && !TITLE_ONLY_FILE.test(title)) return null;
  const { url, version, modifiedAt } = facts;
  return {
    remoteId: encodeDocument(id),
    remoteType: id.type,
    title,
    url,
    // 读不了的类型没有对应的格式，这个值只用来占位。
    format: format ?? "text",
    version,
    modifiedAt,
    path,
    ...(format ? {} : { unreadable: true }),
  };
}

/** 上传的文件只能按扩展名判断；资料库读不了的返回 null。 */
export function formatOf(id: DocumentId, title: string): LibraryFileFormat | null {
  if (id.type === "docx") return "markdown";
  return id.type === "file" ? libraryFormatOf(title) : "xlsx";
}

async function* eachEntry(
  api: FeishuApi,
  remoteId: string,
  labels: FeishuLabels,
  scope: CallScope,
): AsyncGenerator<Entry[], void, undefined> {
  const source = decodeSource(remoteId);
  switch (source.kind) {
    case "document":
      yield [{ ...source.document, path: "", shortcut: false }];
      return;
    case "folder":
      yield* driveEntries(api, source.token, labels, scope);
      return;
    case "space":
      yield* wikiEntries(api, source.spaceId, { token: null, path: "" }, labels, scope);
      return;
    case "node": {
      const node = await readWikiNode(api, source.nodeToken, scope).catch((error: unknown) => {
        throw asSourceFailure(error);
      });
      // 节点被移到别的知识库后，列出下级要用它现在所在的知识库。
      const root = { token: node.token, path: plainName(node.title, labels.untitled) };
      yield [{ type: node.type, token: node.documentToken, path: "", shortcut: false }];
      yield* wikiEntries(api, node.spaceId, root, labels, scope);
      return;
    }
  }
}

async function* wikiEntries(
  api: FeishuApi,
  spaceId: string,
  root: { token: string | null; path: string },
  labels: FeishuLabels,
  scope: CallScope,
): AsyncGenerator<Entry[], void, undefined> {
  const visited = new Set<string | null>([root.token]);
  const pending = [root];
  for (let parent = pending.pop(); parent; parent = pending.pop()) {
    const pages = wikiChildren(api, spaceId, parent.token, scope);
    for await (const nodes of reachable(pages, parent === root)) {
      yield nodes.map((node) => ({
        type: node.type,
        token: node.documentToken,
        path: parent.path,
        shortcut: node.shortcut,
      }));
      // 快捷方式下面没有自己的内容，沿着它走会重复列出别处的整棵树。
      for (const node of nodes.filter((child) => child.hasChildren && !child.shortcut)) {
        if (visited.has(node.token)) continue;
        visited.add(node.token);
        pending.push({ token: node.token, path: childPath(parent.path, node.title, labels) });
      }
    }
  }
}

async function* driveEntries(
  api: FeishuApi,
  folder: string,
  labels: FeishuLabels,
  scope: CallScope,
): AsyncGenerator<Entry[], void, undefined> {
  const root = { token: folder, path: "" };
  const visited = new Set([folder]);
  const pending = [root];
  for (let parent = pending.pop(); parent; parent = pending.pop()) {
    const pages = driveChildren(api, parent.token, scope);
    for await (const children of reachable(pages, parent === root)) {
      yield children
        .filter(({ type }) => type !== "folder")
        .map(({ type, token, shortcut }) => ({ type, token, path: parent.path, shortcut }));
      for (const child of children.filter(({ type, shortcut }) => type === "folder" && !shortcut)) {
        if (visited.has(child.token)) continue;
        visited.add(child.token);
        pending.push({ token: child.token, path: childPath(parent.path, child.name, labels) });
      }
    }
  }
}

/**
 * 下级文件夹可能刚被删除，或者单独收回了权限：跳过它继续列，里面原来的文档随后会逐篇核实。
 * 来源本身打不开时才算失败。
 */
async function* reachable<T>(
  pages: AsyncIterable<T>,
  isRoot: boolean,
): AsyncGenerator<T, void, undefined> {
  try {
    yield* pages;
  } catch (error) {
    if (isRoot || !(error instanceof ConnectorError)) throw asSourceFailure(error);
    if (error.code !== "document-removed" && error.code !== "document-forbidden") throw error;
  }
}

function childPath(parent: string, name: string | null, labels: FeishuLabels): string {
  const own = plainName(name, labels.untitled);
  return parent ? parent + PATH_SEPARATOR + own : own;
}
