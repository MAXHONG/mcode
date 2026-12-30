import type { FolderEntry } from "./client.js";
import { nameOf, pathSegments, type RemotePath, segmentsOf } from "./remotePath.js";

/**
 * Nextcloud、ownCloud 的网页地址和 WebDAV 地址互相换算。别的网盘只有 WebDAV 地址，在浏览器里打开
 * 会问用户名和密码，所以不给链接。
 */
interface CloudSite {
  /** 网站首页，结尾没有“/”。 */
  address: string;
  /** 用户填的位置在网页的“文件”里是哪个文件夹。 */
  root: string[];
}

function siteOf(server: string): CloudSite | null {
  const [, address, root = ""] =
    /^(.*)\/remote\.php\/(?:dav\/files\/[^/]+|webdav)\/(.*)$/su.exec(server) ?? [];
  return address === undefined ? null : { address, root: pathSegments(root) ?? [] };
}

export function webLink(
  server: string,
  { path, folder, fileId }: Pick<FolderEntry, "path" | "folder" | "fileId">,
): string | null {
  const site = siteOf(server);
  if (!site) return null;
  if (!folder) return /^\d+$/u.test(fileId ?? "") ? `${site.address}/index.php/f/${fileId}` : null;
  const names = [...site.root, ...segmentsOf(path)].map((segment) => nameOf(`/${segment}`));
  const dir = encodeURIComponent(`/${names.join("/")}`);
  return `${site.address}/index.php/apps/files/?dir=${dir}`;
}

/** 网页上打开文件夹时的地址：“/apps/files/?dir=/公司制度”。单个文件的只有编号，对应不到路径。 */
export function folderOfWebLink(server: string, link: URL): RemotePath | null {
  const site = siteOf(server);
  if (!site || !link.pathname.startsWith(`${new URL(site.address).pathname}/`.replace("//", "/")))
    return null;
  const dir = link.searchParams.get("dir");
  if (dir === null || !/\/apps\/files(?:\/|$)/u.test(link.pathname)) return null;
  const segments = pathSegments(dir.split("/").map(encodeURIComponent).join("/"));
  if (!segments || !site.root.every((segment, index) => segments[index] === segment)) return null;
  const inside = segments.slice(site.root.length);
  return inside.length > 0 ? `/${inside.join("/")}/` : "/";
}
