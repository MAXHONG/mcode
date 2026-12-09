import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import {
  normalizeFavoriteTags,
  parseFavoriteMarkdown,
  serializeFavoriteMarkdown,
  suggestFavoriteTitle,
  type CreateFavoriteInput,
  type FavoriteEntry,
  type FavoritesStorageInfo,
  type FavoriteTagStat,
  type ListFavoritesInput,
  type ListFavoritesResult,
  type UpdateFavoriteInput,
} from "@mcode/shared";
import { getMcodeDataRootDir } from "#src/paths.js";
import { createServiceLogger } from "../logger/serviceLogger.js";
import type { IFavoritesService } from "./contract.js";

const log = createServiceLogger("favorites-service");
const DEFAULT_FAVORITES_DIR_NAME = "favorites";
const FAVORITES_CONFIG_FILE_NAME = "favorites-config.json";
const TRASH_DIR_NAME = ".trash";

interface FavoritesConfigFile {
  storageDir?: string | null;
}

function isEnoent(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === "ENOENT"
  );
}

function sanitizeFileSlug(title: string): string {
  const withoutControlChars = Array.from(title.trim())
    .map((ch) => (ch.charCodeAt(0) < 0x20 ? "_" : ch))
    .join("");
  return (
    withoutControlChars
      .replace(/[<>:"/\\|?*]/gu, "_")
      .replace(/\s+/gu, "-")
      .replace(/-+/gu, "-")
      .replace(/^[-_.]+|[-_.]+$/gu, "")
      .slice(0, 48) || "favorite"
  );
}

async function atomicWriteUtf8(filePath: string, content: string): Promise<void> {
  const tempPath = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tempPath, content, "utf8");
  await rename(tempPath, filePath);
}

export interface CreateFavoritesServiceOptions {
  /** 仅用于测试覆盖默认数据根目录；生产默认使用 getMcodeDataRootDir()（~/.mcode）。 */
  dataRootDir?: string;
}

export function createFavoritesService(
  options?: CreateFavoritesServiceOptions,
): IFavoritesService {
  const resolveDataRoot = () => options?.dataRootDir?.trim() || getMcodeDataRootDir();
  const resolveDefaultStorageDir = () => join(resolveDataRoot(), DEFAULT_FAVORITES_DIR_NAME);
  const resolveConfigFilePath = () => join(resolveDataRoot(), FAVORITES_CONFIG_FILE_NAME);

  async function readConfig(): Promise<FavoritesConfigFile> {
    try {
      const raw = await readFile(resolveConfigFilePath(), "utf8");
      const parsed = JSON.parse(raw) as FavoritesConfigFile;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (error) {
      if (!isEnoent(error)) {
        log.warn("读取收藏夹配置文件失败，回退默认目录", {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return {};
    }
  }

  async function resolveStorageInfo(): Promise<FavoritesStorageInfo> {
    const defaultStorageDir = resolveDefaultStorageDir();
    const cfg = await readConfig();
    const customDir =
      typeof cfg.storageDir === "string" && cfg.storageDir.trim() && isAbsolute(cfg.storageDir.trim())
        ? resolve(cfg.storageDir.trim())
        : null;
    const storageDir = customDir ?? defaultStorageDir;
    return {
      storageDir,
      defaultStorageDir,
      isCustomDir: Boolean(customDir && customDir !== defaultStorageDir),
    };
  }

  async function ensureDir(dir: string): Promise<void> {
    await mkdir(dir, { recursive: true });
  }

  async function scanEntriesInDir(dir: string): Promise<Array<{ entry: FavoriteEntry; fileName: string }>> {
    let dirEntries;
    try {
      dirEntries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (isEnoent(error)) return [];
      throw error;
    }

    const results: Array<{ entry: FavoriteEntry; fileName: string }> = [];
    for (const dirent of dirEntries) {
      if (!dirent.isFile() || !dirent.name.toLowerCase().endsWith(".md")) continue;
      const fullPath = join(dir, dirent.name);
      try {
        const [raw, info] = await Promise.all([readFile(fullPath, "utf8"), stat(fullPath)]);
        const fallbackId = dirent.name.replace(/\.md$/iu, "");
        const entry = parseFavoriteMarkdown(raw, {
          id: fallbackId,
          filePath: fullPath,
          mtimeMs: Math.trunc(info.mtimeMs),
        });
        results.push({ entry, fileName: dirent.name });
      } catch (error) {
        log.warn("跳过无法读取的收藏文件", {
          filePath: fullPath,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    return results;
  }

  function sortEntries(entries: FavoriteEntry[]): FavoriteEntry[] {
    return entries.sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
      return b.createdAt - a.createdAt;
    });
  }

  function collectTagStats(entries: readonly FavoriteEntry[]): FavoriteTagStat[] {
    const counts = new Map<string, { tag: string; count: number }>();
    for (const entry of entries) {
      for (const tag of entry.tags) {
        const key = tag.toLowerCase();
        const existing = counts.get(key);
        if (existing) existing.count += 1;
        else counts.set(key, { tag, count: 1 });
      }
    }
    return [...counts.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  }

  return {
    async list(input?: ListFavoritesInput): Promise<ListFavoritesResult> {
      const storageInfo = await resolveStorageInfo();
      const scanned = await scanEntriesInDir(storageInfo.storageDir);
      const allEntries = sortEntries(scanned.map((item) => item.entry));
      const allTags = collectTagStats(allEntries);

      const query = input?.query?.trim().toLowerCase() ?? "";
      const filterTags = normalizeFavoriteTags(input?.tags).map((t) => t.toLowerCase());
      const pinnedOnly = input?.pinnedOnly === true;

      const filtered = allEntries.filter((entry) => {
        if (pinnedOnly && !entry.pinned) return false;
        if (filterTags.length > 0) {
          const entryTags = new Set(entry.tags.map((t) => t.toLowerCase()));
          for (const requiredTag of filterTags) {
            if (!entryTags.has(requiredTag)) return false;
          }
        }
        if (query) {
          const haystack = [
            entry.title,
            entry.content,
            entry.note ?? "",
            entry.source?.projectName ?? "",
            entry.source?.sessionTitle ?? "",
            ...entry.tags,
          ]
            .join("\n")
            .toLowerCase();
          if (!haystack.includes(query)) return false;
        }
        return true;
      });

      return {
        ...storageInfo,
        items: filtered,
        allTags,
      };
    },

    async save(input: CreateFavoriteInput): Promise<FavoriteEntry> {
      const content = input.content.trim();
      if (!content) {
        throw new Error("收藏内容不能为空");
      }
      const storageInfo = await resolveStorageInfo();
      await ensureDir(storageInfo.storageDir);

      const scanned = await scanEntriesInDir(storageInfo.storageDir);
      const now = Date.now();
      const normalizedTags = normalizeFavoriteTags(input.tags);

      // 若同一条消息已经收藏过，直接原地更新而不是产生重复副本
      const existingMatch = input.source?.messageId
        ? scanned.find((row) => row.entry.source?.messageId === input.source?.messageId)
        : undefined;

      if (existingMatch) {
        const updated: FavoriteEntry = {
          ...existingMatch.entry,
          title: input.title?.trim() || existingMatch.entry.title,
          content,
          tags: normalizedTags,
          note: input.note?.trim() || undefined,
          pinned: input.pinned ?? existingMatch.entry.pinned,
          source: input.source ?? existingMatch.entry.source,
          updatedAt: now,
        };
        const targetPath = join(storageInfo.storageDir, existingMatch.fileName);
        await atomicWriteUtf8(targetPath, serializeFavoriteMarkdown(updated));
        return { ...updated, filePath: targetPath };
      }

      const id = `fav_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
      const title = input.title?.trim() || suggestFavoriteTitle(content, input.source?.sessionTitle);
      const fileName = `${sanitizeFileSlug(title)}-${id.slice(-6)}.md`;
      const targetPath = join(storageInfo.storageDir, fileName);

      const entry: FavoriteEntry = {
        id,
        title,
        content,
        tags: normalizedTags,
        ...(input.note?.trim() ? { note: input.note.trim() } : {}),
        pinned: input.pinned === true,
        ...(input.source ? { source: input.source } : {}),
        createdAt: now,
        updatedAt: now,
        filePath: targetPath,
      };

      await atomicWriteUtf8(targetPath, serializeFavoriteMarkdown(entry));
      log.info("已保存新收藏", { id, fileName, tagCount: normalizedTags.length });
      return entry;
    },

    async update(input: UpdateFavoriteInput): Promise<FavoriteEntry> {
      const storageInfo = await resolveStorageInfo();
      const scanned = await scanEntriesInDir(storageInfo.storageDir);
      const match = scanned.find((row) => row.entry.id === input.id);
      if (!match) {
        throw new Error(`Favorite entry not found: ${input.id}`);
      }
      const nextContent = input.content !== undefined ? input.content.trim() : match.entry.content;
      if (!nextContent) {
        throw new Error("收藏内容不能为空");
      }
      const nextTitle =
        input.title !== undefined
          ? input.title.trim() || suggestFavoriteTitle(nextContent, match.entry.source?.sessionTitle)
          : match.entry.title;
      const nextNote =
        input.note !== undefined ? (input.note.trim() || undefined) : match.entry.note;

      const updated: FavoriteEntry = {
        ...match.entry,
        title: nextTitle,
        content: nextContent,
        tags: input.tags !== undefined ? normalizeFavoriteTags(input.tags) : match.entry.tags,
        ...(nextNote ? { note: nextNote } : { note: undefined }),
        pinned: input.pinned !== undefined ? input.pinned : match.entry.pinned,
        updatedAt: Date.now(),
      };
      const targetPath = join(storageInfo.storageDir, match.fileName);
      await atomicWriteUtf8(targetPath, serializeFavoriteMarkdown(updated));
      return { ...updated, filePath: targetPath };
    },

    async remove(id: string): Promise<{ removed: boolean; trashedId?: string }> {
      const storageInfo = await resolveStorageInfo();
      const scanned = await scanEntriesInDir(storageInfo.storageDir);
      const match = scanned.find((row) => row.entry.id === id);
      if (!match) return { removed: false };

      // 软删除至 .trash/ 子目录，支持撤销恢复并防止手滑永久丢失
      const trashDir = join(storageInfo.storageDir, TRASH_DIR_NAME);
      await ensureDir(trashDir);
      const sourcePath = join(storageInfo.storageDir, match.fileName);
      const trashPath = join(trashDir, match.fileName);
      await rename(sourcePath, trashPath);
      log.info("收藏条目已移入回收站", { id, fileName: match.fileName });
      return { removed: true, trashedId: id };
    },

    async restore(id: string): Promise<FavoriteEntry | null> {
      const storageInfo = await resolveStorageInfo();
      const trashDir = join(storageInfo.storageDir, TRASH_DIR_NAME);
      const trashed = await scanEntriesInDir(trashDir);
      const match = trashed.find((row) => row.entry.id === id);
      if (!match) return null;

      await ensureDir(storageInfo.storageDir);
      const fromPath = join(trashDir, match.fileName);
      const toPath = join(storageInfo.storageDir, match.fileName);
      await rename(fromPath, toPath);
      log.info("收藏条目已从回收站还原", { id, fileName: match.fileName });
      return { ...match.entry, filePath: toPath };
    },

    async getStorageInfo(): Promise<FavoritesStorageInfo> {
      return await resolveStorageInfo();
    },

    async setStorageDir(dir: string | null): Promise<FavoritesStorageInfo> {
      const trimmed = typeof dir === "string" ? dir.trim() : "";
      if (trimmed && !isAbsolute(trimmed)) {
        throw new Error("收藏夹存储目录必须是绝对路径");
      }
      const nextDir = trimmed ? resolve(trimmed) : null;
      if (nextDir) {
        await ensureDir(nextDir);
      }
      const dataRoot = resolveDataRoot();
      await ensureDir(dataRoot);
      const config: FavoritesConfigFile = { storageDir: nextDir };
      await atomicWriteUtf8(resolveConfigFilePath(), `${JSON.stringify(config, null, 2)}\n`);
      return await resolveStorageInfo();
    },
  };
}
