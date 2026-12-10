import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import {
  normalizeFavoriteTags,
  serializeFavoriteMarkdown,
  suggestFavoriteTitle,
  type CreateFavoriteInput,
  type FavoriteEntry,
  type FavoriteSourceRef,
  type FavoritesStorageInfo,
  type FavoriteTagStat,
  type ListFavoritesInput,
  type ListFavoritesResult,
  type UpdateFavoriteInput,
} from "@mcode/shared";
import { getMcodeDataRootDir } from "#src/paths.js";
import { createServiceLogger } from "../logger/serviceLogger.js";
import type { IFavoritesService } from "./contract.js";
import {
  dedupeFavoriteRecordsById,
  moveFavoriteFile,
  pickAvailableFileName,
  pickLatestRecord,
  runSerializedInDirectory,
  scanFavoriteFiles,
  writeFavoriteFile,
  type FavoriteFileRecord,
} from "./favoritesStore.js";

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

/**
 * 同来源判定键：(sessionId, messageId)。没有 messageId 的手动收藏不参与去重。
 */
function favoriteSourceKey(source: FavoriteSourceRef | undefined): string | null {
  const messageId = source?.messageId?.trim();
  if (!messageId) return null;
  return `${source?.sessionId?.trim() ?? ""}\u0000${messageId}`;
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

  /** 读取目录并按 id 去重；所有调用方都在该目录的串行队列内执行。 */
  async function loadEntries(dir: string): Promise<FavoriteFileRecord[]> {
    return dedupeFavoriteRecordsById(dir, await scanFavoriteFiles(dir));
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
      const records = await runSerializedInDirectory(storageInfo.storageDir, () =>
        loadEntries(storageInfo.storageDir),
      );
      const allEntries = sortEntries(records.map((item) => item.entry));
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
      const dir = storageInfo.storageDir;
      // 修复原因：旧实现「扫描 → 判断是否已收藏 → 写入」不在锁内，同一消息并行 save 两次会各写一份。
      // 现在整个判定与写入都在该目录的串行队列内完成。
      return await runSerializedInDirectory(dir, async () => {
        await ensureDir(dir);
        const records = await loadEntries(dir);
        const now = Date.now();
        const normalizedTags = normalizeFavoriteTags(input.tags);

        // 修复原因：旧实现只按 messageId 匹配，不同会话里 ID 相同的消息会被误合并；
        // 去重键改为 (sessionId, messageId)。
        const sourceKey = favoriteSourceKey(input.source);
        const existingMatch = sourceKey
          ? pickLatestRecord(records.filter((row) => favoriteSourceKey(row.entry.source) === sourceKey))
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
          const written = await writeFavoriteFile(
            dir,
            existingMatch.fileName,
            serializeFavoriteMarkdown(updated),
          );
          return written.entry;
        }

        const id = `fav_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
        const title =
          input.title?.trim() || suggestFavoriteTitle(content, input.source?.sessionTitle);
        const fileName = await pickAvailableFileName(
          dir,
          `${sanitizeFileSlug(title)}-${id.slice(-6)}.md`,
          records.map((row) => row.fileName),
        );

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
        };

        const written = await writeFavoriteFile(dir, fileName, serializeFavoriteMarkdown(entry));
        log.info("已保存新收藏", { id, fileName, tagCount: normalizedTags.length });
        return written.entry;
      });
    },

    async update(input: UpdateFavoriteInput): Promise<FavoriteEntry> {
      const storageInfo = await resolveStorageInfo();
      const dir = storageInfo.storageDir;
      return await runSerializedInDirectory(dir, async () => {
        // loadEntries 会按 mtime/size 校验缓存：外部编辑器刚改过的文件会被重新解析后再合并。
        const records = await loadEntries(dir);
        const match = records.find((row) => row.entry.id === input.id);
        if (!match) {
          throw new Error(`Favorite entry not found: ${input.id}`);
        }
        const nextContent =
          input.content !== undefined ? input.content.trim() : match.entry.content;
        if (!nextContent) {
          throw new Error("收藏内容不能为空");
        }
        const nextTitle =
          input.title !== undefined
            ? input.title.trim() ||
              suggestFavoriteTitle(nextContent, match.entry.source?.sessionTitle)
            : match.entry.title;
        const nextNote =
          input.note !== undefined ? input.note.trim() || undefined : match.entry.note;

        const updated: FavoriteEntry = {
          ...match.entry,
          title: nextTitle,
          content: nextContent,
          tags: input.tags !== undefined ? normalizeFavoriteTags(input.tags) : match.entry.tags,
          ...(nextNote ? { note: nextNote } : { note: undefined }),
          pinned: input.pinned !== undefined ? input.pinned : match.entry.pinned,
          updatedAt: Date.now(),
        };
        const written = await writeFavoriteFile(
          dir,
          match.fileName,
          serializeFavoriteMarkdown(updated),
        );
        return written.entry;
      });
    },

    async remove(id: string): Promise<{ removed: boolean; trashedId?: string }> {
      const storageInfo = await resolveStorageInfo();
      const dir = storageInfo.storageDir;
      return await runSerializedInDirectory(dir, async () => {
        // 修复原因：同一 id 存在多份文件（手动复制）时，只移走一份会让旧副本在 list 中重新冒出来；
        // 这里把同 id 的全部文件一起移入回收站。
        const matches = (await scanFavoriteFiles(dir)).filter((row) => row.entry.id === id);
        if (matches.length === 0) return { removed: false };

        // 软删除至 .trash/ 子目录，支持撤销恢复并防止手滑永久丢失
        const trashDir = join(dir, TRASH_DIR_NAME);
        await ensureDir(trashDir);
        const trashNames = (await scanFavoriteFiles(trashDir)).map((row) => row.fileName);
        for (const match of matches) {
          const trashName = await pickAvailableFileName(trashDir, match.fileName, trashNames);
          trashNames.push(trashName);
          await moveFavoriteFile(dir, match.fileName, trashDir, trashName);
        }
        log.info("收藏条目已移入回收站", {
          id,
          fileNames: matches.map((match) => match.fileName),
        });
        return { removed: true, trashedId: id };
      });
    },

    async restore(id: string): Promise<FavoriteEntry | null> {
      const storageInfo = await resolveStorageInfo();
      const dir = storageInfo.storageDir;
      return await runSerializedInDirectory(dir, async () => {
        const trashDir = join(dir, TRASH_DIR_NAME);
        const match = pickLatestRecord(
          (await scanFavoriteFiles(trashDir)).filter((row) => row.entry.id === id),
        );
        if (!match) return null;

        await ensureDir(dir);
        const records = await loadEntries(dir);
        // 修复原因：删除 → 重新收藏同一条消息 → 点撤销时，旧实现直接把回收站文件移回，
        // 目录里出现两条同来源收藏。已有同 id 或同 (sessionId, messageId) 条目时返回现有条目，
        // 回收站文件保持不动。
        const sourceKey = favoriteSourceKey(match.entry.source);
        const existing =
          records.find((row) => row.entry.id === id) ??
          (sourceKey
            ? pickLatestRecord(
                records.filter((row) => favoriteSourceKey(row.entry.source) === sourceKey),
              )
            : undefined);
        if (existing) {
          log.info("收藏还原跳过：目录中已存在同一条目", {
            id,
            existingId: existing.entry.id,
            fileName: existing.fileName,
          });
          return existing.entry;
        }

        const targetName = await pickAvailableFileName(
          dir,
          match.fileName,
          records.map((row) => row.fileName),
        );
        const restored = await moveFavoriteFile(trashDir, match.fileName, dir, targetName);
        log.info("收藏条目已从回收站还原", { id, fileName: targetName });
        return restored.entry;
      });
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
