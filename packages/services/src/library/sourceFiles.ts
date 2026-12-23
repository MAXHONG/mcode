import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, open, opendir, stat } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import {
  isLegacyLibraryFile,
  LIBRARY_LIMITS,
  LibraryError,
  type LibraryFileFormat,
  type LibrarySourceKind,
  libraryFormatOf,
} from "@mcode/shared";

export interface SourceFile {
  kind: LibrarySourceKind;
  /** 识别同一份文档的键：本机文件为绝对路径，上传文件为文件名。 */
  key: string;
  path: string;
  fileName: string;
  format: LibraryFileFormat;
  sizeBytes: number;
  modifiedAt: number;
  hash: string;
}

interface FileFacts {
  sizeBytes: number;
  modifiedAt: number;
}

/** 误选整个磁盘时及时停下：扫过这么多条目仍没有凑够文件，就按文件太多处理。 */
const MAX_SCANNED_ENTRIES = 50_000;

function errorCode(error: unknown): string | null {
  return error instanceof Error && "code" in error ? String(error.code) : null;
}

function isNotFound(error: unknown): boolean {
  const code = errorCode(error);
  return code === "ENOENT" || code === "ENOTDIR";
}

/** 文件系统错误换成不带路径的错误码。 */
export function toFileError(error: unknown): LibraryError {
  if (error instanceof LibraryError) return error;
  return new LibraryError(isNotFound(error) ? "file-not-found" : "file-unreadable");
}

/** 不存在或不再是文件时返回 null；没有权限等无法判断的情况抛错。 */
export async function statFile(path: string): Promise<FileFacts | null> {
  try {
    const info = await stat(path);
    return info.isFile() ? { sizeBytes: info.size, modifiedAt: Math.trunc(info.mtimeMs) } : null;
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

/** 只有确定不存在才返回 false。 */
export async function mayExist(path: string | null): Promise<boolean> {
  if (!path) return false;
  return access(path).then(
    () => true,
    (error: unknown) => !isNotFound(error),
  );
}

/** 权限和占用问题要真的读一下才知道。 */
export async function canRead(path: string): Promise<boolean> {
  try {
    const file = await open(path, "r");
    try {
      await file.read(Buffer.alloc(1), 0, 1, 0);
    } finally {
      await file.close();
    }
    return true;
  } catch {
    return false;
  }
}

export async function hashFile(path: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
  return hash.digest("hex");
}

/** 同一个文件只有一个键：统一 macOS 的 Unicode 写法，Windows 路径不分大小写。 */
export function localFileKey(path: string): string {
  const key = resolve(path).normalize("NFC");
  return process.platform === "win32" ? key.toLowerCase() : key;
}

function sizeLimitOf(format: LibraryFileFormat): number {
  return format === "docx" || format === "xlsx" || format === "pdf"
    ? LIBRARY_LIMITS.maxFileBytes
    : LIBRARY_LIMITS.maxTextFileBytes;
}

/** 按扩展名和大小判断能不能导入。 */
export function requireImportable(fileName: string, sizeBytes: number): LibraryFileFormat {
  const format = libraryFormatOf(fileName);
  if (!format)
    throw new LibraryError(
      isLegacyLibraryFile(fileName) ? "format-legacy" : "format-unsupported",
      /\.([a-z0-9]{1,10})$/iu.exec(fileName)?.[1]?.toLowerCase(),
    );
  if (sizeBytes === 0) throw new LibraryError("file-empty");
  const limit = sizeLimitOf(format);
  if (sizeBytes > limit)
    throw new LibraryError("file-too-large", String(Math.floor(limit / 1024 / 1024)));
  return format;
}

export interface FoundFile {
  path: string;
  /** 文件或文件夹本身打不开。 */
  error?: LibraryError;
}

/**
 * 展开要导入的路径。文件夹里不支持的格式直接忽略，老版本 Office 文件留下来提示用户另存；
 * 隐藏项、依赖目录、符号链接和 Office 临时文件不看。超过数量上限立即停止。
 */
export async function expandPaths(paths: readonly string[]): Promise<FoundFile[]> {
  const found = new Map<string, FoundFile>();
  let scanned = 0;
  const add = (file: FoundFile) => {
    found.set(localFileKey(file.path), file);
    if (found.size > LIBRARY_LIMITS.maxFilesPerImport) throw tooManyFiles();
  };
  const walk = async (directory: string): Promise<void> => {
    const folders: string[] = [];
    try {
      for await (const entry of await opendir(directory)) {
        scanned += 1;
        if (scanned > MAX_SCANNED_ENTRIES) throw tooManyFiles();
        if (entry.name.startsWith(".") || entry.name.startsWith("~$")) continue;
        const path = join(directory, entry.name);
        if (entry.isDirectory() && entry.name !== "node_modules") folders.push(path);
        else if (entry.isFile() && (libraryFormatOf(entry.name) || isLegacyLibraryFile(entry.name)))
          add({ path });
      }
    } catch (error) {
      if (error instanceof LibraryError) throw error;
      add({ path: directory, error: toFileError(error) });
    }
    for (const folder of folders.sort()) await walk(folder);
  };
  for (const input of paths) {
    const path = resolve(input);
    try {
      if ((await stat(path)).isDirectory()) await walk(path);
      else add({ path });
    } catch (error) {
      if (error instanceof LibraryError) throw error;
      add({ path, error: toFileError(error) });
    }
  }
  return [...found.values()];
}

function tooManyFiles(): LibraryError {
  return new LibraryError("too-many-files", String(LIBRARY_LIMITS.maxFilesPerImport));
}

export function displayName(path: string): string {
  return basename(path) || path;
}
