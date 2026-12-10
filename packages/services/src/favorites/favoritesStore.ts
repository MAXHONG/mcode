import { randomUUID } from "node:crypto";
import { readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseFavoriteMarkdown, type FavoriteEntry } from "@mcode/shared";
import { createServiceLogger } from "../logger/serviceLogger.js";

/**
 * 收藏目录的串行写入队列与内存索引（favorites-service 内部实现，不对外导出）。
 *
 * 修复原因：
 * 1. 旧实现每次 save/update/remove 都全量 readdir + readFile + 解析所有 .md，且没有串行锁：
 *    同一 messageId 并行 save 两次会各自扫描到「不存在」后各写一份，产生重复条目。
 * 2. Desktop Host 与远程工作区服务集合会各自 createFavoritesService()，因此队列与索引必须是
 *    模块级、按 resolve(dir) 归一的单例，不能挂在服务实例上。
 *
 * 索引以 (mtimeMs, size, ino) 校验每个文件：每次扫描仍 readdir + stat，但只重新解析变化过的文件，
 * 外部编辑器（Obsidian / VS Code）的修改、新增和删除在下一次扫描即可读到。
 */

const log = createServiceLogger("favorites-store");

export interface FavoriteFileRecord {
  fileName: string;
  entry: FavoriteEntry;
}

interface CachedFavoriteFile extends FavoriteFileRecord {
  mtimeMs: number;
  size: number;
  ino: number;
}

interface DirectoryIndex {
  files: Map<string, CachedFavoriteFile>;
  /** 已告警过的重复 id 组合，避免每次 list 都刷 warn 日志。 */
  warnedDuplicates: Set<string>;
}

const directoryQueues = new Map<string, Promise<void>>();
const directoryIndexes = new Map<string, DirectoryIndex>();

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

function getDirectoryIndex(dir: string): DirectoryIndex {
  const key = resolve(dir);
  let index = directoryIndexes.get(key);
  if (!index) {
    index = { files: new Map(), warnedDuplicates: new Set() };
    directoryIndexes.set(key, index);
  }
  return index;
}

function copyRecord(record: FavoriteFileRecord): FavoriteFileRecord {
  const { entry } = record;
  return {
    fileName: record.fileName,
    entry: {
      ...entry,
      tags: [...entry.tags],
      ...(entry.source ? { source: { ...entry.source } } : {}),
    },
  };
}

function parseRecord(
  dir: string,
  fileName: string,
  raw: string,
  info: { mtimeMs: number; size: number; ino: number },
): CachedFavoriteFile {
  const entry = parseFavoriteMarkdown(raw, {
    id: fileName.replace(/\.md$/iu, ""),
    filePath: join(dir, fileName),
    mtimeMs: Math.trunc(info.mtimeMs),
  });
  return { fileName, entry, mtimeMs: info.mtimeMs, size: info.size, ino: info.ino };
}

/**
 * 同一目录的所有收藏操作排进同一条 Promise 链；前一个任务失败不影响后续任务。
 */
export function runSerializedInDirectory<T>(dir: string, task: () => Promise<T>): Promise<T> {
  const key = resolve(dir);
  const previous = directoryQueues.get(key) ?? Promise.resolve();
  const run = previous.then(task);
  const tail = run.then(
    () => undefined,
    () => undefined,
  );
  directoryQueues.set(key, tail);
  void tail.then(() => {
    if (directoryQueues.get(key) === tail) directoryQueues.delete(key);
  });
  return run;
}

/**
 * 扫描目录下的 .md 收藏文件；未变化的文件直接复用内存索引，不再读取与解析。
 */
export async function scanFavoriteFiles(dir: string): Promise<FavoriteFileRecord[]> {
  const index = getDirectoryIndex(dir);
  let dirents;
  try {
    dirents = await readdir(dir, { withFileTypes: true });
  } catch (error) {
    if (isEnoent(error)) {
      index.files.clear();
      return [];
    }
    throw error;
  }

  const seen = new Set<string>();
  const records: FavoriteFileRecord[] = [];
  let reparsed = 0;
  for (const dirent of dirents) {
    if (!dirent.isFile() || !dirent.name.toLowerCase().endsWith(".md")) continue;
    seen.add(dirent.name);
    const fullPath = join(dir, dirent.name);
    try {
      // 先 stat 再读：读取期间文件若又被改动，下次扫描会因 mtime/size 变化重新解析。
      const info = await stat(fullPath);
      const cached = index.files.get(dirent.name);
      if (
        cached &&
        cached.mtimeMs === info.mtimeMs &&
        cached.size === info.size &&
        cached.ino === info.ino
      ) {
        records.push(copyRecord(cached));
        continue;
      }
      const raw = await readFile(fullPath, "utf8");
      const record = parseRecord(dir, dirent.name, raw, info);
      index.files.set(dirent.name, record);
      records.push(copyRecord(record));
      reparsed += 1;
    } catch (error) {
      index.files.delete(dirent.name);
      log.warn("跳过无法读取的收藏文件", {
        filePath: fullPath,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
  // Map 迭代期间删除当前键是安全的（规范保证已访问的键不受影响）。
  for (const name of index.files.keys()) {
    if (!seen.has(name)) index.files.delete(name);
  }
  if (reparsed > 0) {
    log.debug("收藏目录索引已刷新", { dir, total: records.length, reparsed });
  }
  return records;
}

function compareFileName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** 取 updatedAt 最新的一条；相同则按文件名字典序取第一条，结果与目录遍历顺序无关。 */
export function pickLatestRecord(
  records: readonly FavoriteFileRecord[],
): FavoriteFileRecord | undefined {
  let best: FavoriteFileRecord | undefined;
  for (const record of records) {
    if (
      !best ||
      record.entry.updatedAt > best.entry.updatedAt ||
      (record.entry.updatedAt === best.entry.updatedAt &&
        compareFileName(record.fileName, best.fileName) < 0)
    ) {
      best = record;
    }
  }
  return best;
}

/**
 * 同一 id 出现在多个文件（例如用户手动复制了 .md）时只保留 updatedAt 最新的一份，
 * 相同则按文件名字典序取第一份，保证 update/remove 命中结果确定。
 */
export function dedupeFavoriteRecordsById(
  dir: string,
  records: readonly FavoriteFileRecord[],
): FavoriteFileRecord[] {
  const groups = new Map<string, FavoriteFileRecord[]>();
  for (const record of records) {
    const group = groups.get(record.entry.id);
    if (group) group.push(record);
    else groups.set(record.entry.id, [record]);
  }
  const index = getDirectoryIndex(dir);
  const result: FavoriteFileRecord[] = [];
  for (const [id, group] of groups) {
    if (group.length === 1) {
      result.push(group[0]!);
      continue;
    }
    const sorted = [...group].sort(
      (a, b) => b.entry.updatedAt - a.entry.updatedAt || compareFileName(a.fileName, b.fileName),
    );
    result.push(sorted[0]!);
    const signature = `${id}\u0000${sorted.map((item) => item.fileName).join("\u0000")}`;
    if (!index.warnedDuplicates.has(signature)) {
      index.warnedDuplicates.add(signature);
      log.warn("收藏目录存在重复 id，已按 updatedAt 保留最新一份", {
        id,
        kept: sorted[0]!.fileName,
        hidden: sorted.slice(1).map((item) => item.fileName),
      });
    }
  }
  return result;
}

async function pathExists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch (error) {
    if (isEnoent(error)) return false;
    throw error;
  }
}

/**
 * 选出目录中尚未被占用的文件名（大小写不敏感比较，兼容 macOS / Windows 默认文件系统），
 * 保证 rename 不会覆盖已有文件。
 */
export async function pickAvailableFileName(
  dir: string,
  preferred: string,
  takenNames: Iterable<string>,
): Promise<string> {
  const taken = new Set([...takenNames].map((name) => name.toLowerCase()));
  const base = preferred.replace(/\.md$/iu, "");
  let candidate = preferred;
  for (let attempt = 0; attempt < 16; attempt += 1) {
    if (!taken.has(candidate.toLowerCase()) && !(await pathExists(join(dir, candidate)))) {
      return candidate;
    }
    candidate = `${base}-${randomUUID().slice(0, 4)}.md`;
  }
  throw new Error(`无法为收藏文件分配可用文件名：${preferred}`);
}

/**
 * 原子写入（.tmp → rename）并把写入结果回填索引；返回值与重新读取该文件得到的条目一致。
 */
export async function writeFavoriteFile(
  dir: string,
  fileName: string,
  content: string,
): Promise<FavoriteFileRecord> {
  const fullPath = join(dir, fileName);
  const tempPath = `${fullPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  try {
    await writeFile(tempPath, content, "utf8");
    await rename(tempPath, fullPath);
  } catch (error) {
    await rm(tempPath, { force: true }).catch(() => undefined);
    throw error;
  }
  const info = await stat(fullPath);
  const record = parseRecord(dir, fileName, content, info);
  getDirectoryIndex(dir).files.set(fileName, record);
  return copyRecord(record);
}

/**
 * 在两个目录之间移动收藏文件（软删除 / 还原），并同步两侧索引。
 */
export async function moveFavoriteFile(
  fromDir: string,
  fileName: string,
  toDir: string,
  targetName: string,
): Promise<FavoriteFileRecord> {
  const targetPath = join(toDir, targetName);
  await rename(join(fromDir, fileName), targetPath);
  getDirectoryIndex(fromDir).files.delete(fileName);
  // 无 frontmatter id 的手写文件以文件名作为 id，改名后需要重新解析才能与磁盘一致。
  const [raw, info] = await Promise.all([readFile(targetPath, "utf8"), stat(targetPath)]);
  const record = parseRecord(toDir, targetName, raw, info);
  getDirectoryIndex(toDir).files.set(targetName, record);
  return copyRecord(record);
}
