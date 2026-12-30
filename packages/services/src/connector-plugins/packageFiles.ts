import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, readdir, readFile, readlink, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import type { ConnectorText } from "@mcode/shared";
import { PLUGIN_MANIFEST_CANDIDATES } from "@mcode/shared/extension-host";
import { reasons } from "./reasons.js";

const MEGABYTE = 1024 * 1024;
const MAX_ENTRIES = 5_000;
const MAX_TOTAL_MEGABYTES = 100;
const MAX_PROGRAM_MEGABYTES = 20;
const MAX_MANIFEST_BYTES = MEGABYTE;

/** 插件本身不能用；reason 写给用户看。 */
export class PackageError extends Error {
  constructor(readonly reason: ConnectorText) {
    super("connector plugin package rejected");
  }
}

interface PackageFile {
  /** 相对插件目录，用“/”分隔。 */
  path: string;
  /** 大小、时间和 inode；没有变就不重新读内容。 */
  stamp: string;
  /** 指向插件目录内部的链接。它指向的文件本身也在清单里。 */
  linkTarget: string | null;
}

export interface PackageListing {
  /** 真实路径。 */
  root: string;
  files: readonly PackageFile[];
  stamp: string;
}

/** 列出插件目录下的全部文件，不读内容。 */
export async function listPackage(rootPath: string): Promise<PackageListing> {
  const root = await realpath(rootPath);
  const files: PackageFile[] = [];
  const pending = [""];
  let entries = 0;
  let bytes = 0;
  for (let folder = pending.pop(); folder !== undefined; folder = pending.pop()) {
    for (const name of await readdir(join(root, folder))) {
      const path = folder ? `${folder}/${name}` : name;
      const info = await lstat(join(root, path));
      entries += 1;
      if (info.isFile()) bytes += info.size;
      if (entries > MAX_ENTRIES || bytes > MAX_TOTAL_MEGABYTES * MEGABYTE)
        throw new PackageError(reasons.packageTooLarge(MAX_ENTRIES, MAX_TOTAL_MEGABYTES));
      if (info.isDirectory()) {
        pending.push(path);
        continue;
      }
      if (!info.isFile() && !info.isSymbolicLink())
        throw new PackageError(reasons.specialFile(path));
      files.push({
        path,
        stamp: `${info.size}:${info.mtimeMs}:${info.ctimeMs}:${info.ino}`,
        linkTarget: info.isSymbolicLink() ? await readInnerLink(root, path) : null,
      });
    }
  }
  // 不能用 localeCompare：同一个插件在不同语言的系统上要得到同一个摘要。
  files.sort((left, right) => (left.path < right.path ? -1 : 1));
  const stamp = sha256(JSON.stringify([root, files]));
  return { root, files, stamp };
}

/**
 * 整个插件的内容摘要，同时取出算摘要时读到的 plugin.json。两者必须是同一次读到的：
 * 否则用户看到的权限和他确认的内容可能不是同一份。
 */
export async function hashPackage(
  listing: PackageListing,
): Promise<{ digest: string; manifest: string | null }> {
  const manifestPath = await findManifest(listing.root);
  let manifest: string | null = null;
  const lines: string[] = [];
  for (const { path, linkTarget } of listing.files) {
    if (linkTarget !== null) {
      lines.push(JSON.stringify([path, "link", linkTarget]));
      continue;
    }
    const file = join(listing.root, path);
    if (path === manifestPath) {
      const content = await readFile(file);
      if (content.length > MAX_MANIFEST_BYTES)
        throw new PackageError(reasons.badDeclaration(path, "larger than 1 MB"));
      manifest = content.toString("utf8");
      lines.push(JSON.stringify([path, "file", sha256(content)]));
    } else {
      const hash = createHash("sha256");
      for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
      lines.push(JSON.stringify([path, "file", hash.digest("hex")]));
    }
  }
  return { digest: sha256(lines.join("\n")), manifest };
}

/** main 指向的程序文件，返回真实路径。Node 按真实路径的后缀决定怎么加载。 */
export async function resolveProgram(root: string, main: string): Promise<string> {
  const program = await realpath(join(root, main)).catch((error: unknown) => {
    if (isMissing(error)) throw new PackageError(reasons.programMissing(main));
    throw error;
  });
  if (!isInside(root, program)) throw new PackageError(reasons.packageEscapes(main));
  const info = await stat(program);
  if (!info.isFile() || !program.endsWith(".mjs"))
    throw new PackageError(reasons.programMissing(main));
  if (info.size > MAX_PROGRAM_MEGABYTES * MEGABYTE)
    throw new PackageError(reasons.programTooLarge(main, MAX_PROGRAM_MEGABYTES));
  return program;
}

/** 只读 plugin.json，不检查其他文件。没有或读不懂时返回 undefined。 */
export async function readManifest(rootPath: string): Promise<unknown> {
  for (const candidate of PLUGIN_MANIFEST_CANDIDATES) {
    try {
      return parseManifest(await readFile(join(rootPath, ...candidate), "utf8"));
    } catch (error) {
      if (isMissing(error)) continue;
      return undefined;
    }
  }
  return undefined;
}

export function parseManifest(text: string | null): unknown {
  try {
    return text === null ? undefined : (JSON.parse(text) as unknown);
  } catch {
    return undefined;
  }
}

export function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

export function sha256(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

/** 和 CLI 相同的查找顺序，第一个存在的生效。返回它在插件目录里的真实位置。 */
async function findManifest(root: string): Promise<string | null> {
  for (const candidate of PLUGIN_MANIFEST_CANDIDATES) {
    try {
      const path = await realpath(join(root, ...candidate));
      return relative(root, path).split(sep).join("/");
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
  }
  return null;
}

async function readInnerLink(root: string, path: string): Promise<string> {
  const link = join(root, path);
  const target = await realpath(link).catch(() => null);
  if (target === null || !isInside(root, target))
    throw new PackageError(reasons.packageEscapes(path));
  return readlink(link);
}

function isInside(root: string, path: string): boolean {
  const inner = relative(root, path);
  return inner !== ".." && !inner.startsWith(`..${sep}`) && !isAbsolute(inner);
}
