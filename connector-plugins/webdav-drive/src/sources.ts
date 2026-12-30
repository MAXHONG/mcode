import { ConnectorError, type ConnectorSourceCandidate } from "@mcode-dev/connector-sdk";
import type { FolderEntry, WebDavClient } from "./client.js";
import { formatOfFile, isIgnored } from "./formats.js";
import { isFolder, nameOf, pathSegments, type RemotePath, ROOT } from "./remotePath.js";
import { folderOfWebLink, webLink } from "./webLinks.js";

const PAGE_SIZE = 200;

/** 整个网盘，加上最上层的文件夹。更深的文件夹可以粘贴它的地址来添加。 */
export async function listSources(
  client: WebDavClient,
  cursor: string | null,
  signal: AbortSignal,
): Promise<{ items: ConnectorSourceCandidate[]; nextCursor: string | null }> {
  const { entries } = await client.list(ROOT, signal);
  const folders = entries
    .filter(({ folder, path }) => folder && !isIgnored(nameOf(path)))
    // 按 id 排，翻页期间有人增删文件夹也不会错位。
    .sort((left, right) => (left.path < right.path ? -1 : 1))
    .filter(({ path }) => cursor === null || path > cursor);
  const room = cursor === null ? PAGE_SIZE - 1 : PAGE_SIZE;
  const page = folders.slice(0, room);
  const items = page.map((entry) => toSource(client, entry));
  return {
    items: cursor === null ? [wholeDrive(client), ...items] : items,
    nextCursor: folders.length > room ? (page.at(-1)?.path ?? null) : null,
  };
}

/** 网盘没有名字，用服务器的域名。detail 不分语言，写不了“整个网盘”。 */
function wholeDrive(client: WebDavClient): ConnectorSourceCandidate {
  const { host } = new URL(client.server);
  const url = webLink(client.server, { path: ROOT, folder: true, fileId: null });
  return { remoteId: ROOT, kind: "library", name: host, url, detail: null };
}

function toSource(client: WebDavClient, entry: FolderEntry): ConnectorSourceCandidate {
  return {
    remoteId: entry.path,
    kind: entry.folder ? "folder" : "document",
    name: nameOf(entry.path),
    url: webLink(client.server, entry),
    detail: null,
  };
}

/** 用户粘贴的地址：网盘的 WebDAV 地址，或者 Nextcloud 网页上打开文件夹时的地址。 */
export async function resolveLink(
  client: WebDavClient,
  link: string,
  signal: AbortSignal,
): Promise<ConnectorSourceCandidate> {
  const path = pathOfLink(client.server, link);
  if (path === null) throw new ConnectorError("link-unsupported");
  if (path === ROOT) return wholeDrive(client);
  const facts = await client.stat(path, signal);
  // 粘贴的地址结尾有没有“/”不一定对，以服务器说的为准。
  const bare = isFolder(path) ? path.slice(0, -1) : path;
  const entry = { ...facts, path: facts.folder ? `${bare}/` : bare };
  if (!facts.folder && formatOfFile(nameOf(bare)) === "ignored")
    throw new ConnectorError("document-unsupported");
  return toSource(client, entry);
}

function pathOfLink(server: string, link: string): RemotePath | null {
  const text = link.trim();
  if (!URL.canParse(text)) return null;
  const url = new URL(text);
  if (url.host !== new URL(server).host || url.username || url.password) return null;
  const folder = folderOfWebLink(server, url);
  if (folder !== null) return folder;
  const root = pathSegments(server) ?? [];
  const segments = pathSegments(text);
  if (!segments || !root.every((segment, index) => segments[index] === segment)) return null;
  const inside = segments.slice(root.length);
  if (inside.length === 0) return ROOT;
  return `/${inside.join("/")}${url.pathname.endsWith("/") ? "/" : ""}`;
}
