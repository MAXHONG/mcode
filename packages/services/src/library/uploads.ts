import { createHash, type Hash, randomUUID } from "node:crypto";
import {
  copyFile,
  type FileHandle,
  mkdir,
  open,
  readdir,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { extname, join } from "node:path";
import {
  type LibraryFileFormat,
  type LibraryImportItem,
  LIBRARY_LIMITS,
  LibraryError,
  type LibraryUploadRequest,
  type LibraryUploadResult,
} from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { LibraryDatabase } from "./database.js";
import { registerSource } from "./documentStore.js";
import type { DocumentRow } from "./documentRows.js";
import { duplicatesOf, noteDuplicate } from "./duplicateStore.js";
import { findRelated, toImportItem } from "./importer.js";
import { mayExist, requireImportable, type SourceFile, statFile } from "./sourceFiles.js";

const MAX_ACTIVE_UPLOADS = 8;
const IDLE_MS = 30 * 60_000;
/** ext4 等文件系统按字节限制文件名长度，中文名很容易超过。 */
const MAX_STORED_NAME_BYTES = 200;

interface ActiveUpload {
  id: string;
  fileName: string;
  format: LibraryFileFormat;
  totalBytes: number;
  received: number;
  partialPath: string;
  handle: FileHandle;
  hash: Hash;
  /** 正在写入；同一个上传的块必须按顺序到达。 */
  busy: boolean;
  idleTimer: NodeJS.Timeout;
}

/** 分块上传。网页版的文件没有别的副本，收完后存进资料库目录，权限只给当前用户。 */
export class LibraryUploads {
  private readonly active = new Map<string, ActiveUpload>();
  private finishing: Promise<unknown> = Promise.resolve();
  private opening = 0;
  private cleaned = false;
  private closed = false;

  constructor(
    private readonly database: LibraryDatabase,
    private readonly dataDir: () => string,
    private readonly logger: ServiceLogger,
  ) {}

  async receive(request: LibraryUploadRequest, bytes: Uint8Array): Promise<LibraryUploadResult> {
    if (request.cancel) {
      if (request.uploadId === null) throw new LibraryError("invalid-request");
      const upload = this.active.get(request.uploadId);
      if (upload) await this.discard(upload);
      return { uploadId: request.uploadId, nextOffset: 0, completed: null };
    }
    const format = requireImportable(request.fileName, request.totalBytes);
    if (
      bytes.byteLength > LIBRARY_LIMITS.uploadChunkBytes ||
      request.offset + bytes.byteLength > request.totalBytes
    )
      throw new LibraryError("invalid-request");
    const upload =
      request.uploadId === null
        ? await this.begin(request, format)
        : this.find(request.uploadId, request);
    if (upload.busy || request.offset !== upload.received)
      throw new LibraryError("conflict", String(upload.received));
    upload.busy = true;
    try {
      await upload.handle.appendFile(bytes);
      upload.hash.update(bytes);
      upload.received += bytes.byteLength;
      upload.idleTimer.refresh();
      const completed = upload.received === upload.totalBytes ? await this.finish(upload) : null;
      return { uploadId: upload.id, nextOffset: upload.received, completed };
    } catch (error) {
      // 写到一半的块无法续传，整份作废，由界面重新上传。
      await this.discard(upload);
      throw error;
    } finally {
      upload.busy = false;
    }
  }

  /** 删除文档的存放副本。删不掉时抛 busy，由调用方保留文档，不能让用户以为已经删干净。 */
  async removeStored(documentId: string): Promise<void> {
    try {
      await rm(join(this.filesDir(), documentId), { recursive: true, force: true, maxRetries: 3 });
    } catch {
      this.logger.warn(undefined, "library stored copy not removed", { documentId });
      throw new LibraryError("busy");
    }
  }

  /** 清理上次异常退出留下的未完成上传。可能有别的进程正在上传，只清理长时间没有动过的。 */
  async cleanLeftovers(): Promise<void> {
    if (this.cleaned) return;
    this.cleaned = true;
    for (const name of await readdir(this.uploadsDir()).catch(() => [] as string[])) {
      const path = join(this.uploadsDir(), name);
      const info = await stat(path).catch(() => null);
      if (info && Date.now() - info.mtimeMs > IDLE_MS)
        await rm(path, { force: true }).catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    await this.finishing.catch(() => undefined);
    await Promise.all([...this.active.values()].map((upload) => this.discard(upload)));
  }

  private uploadsDir(): string {
    return join(this.dataDir(), "uploads");
  }

  private filesDir(): string {
    return join(this.dataDir(), "files");
  }

  private find(uploadId: string, request: LibraryUploadRequest): ActiveUpload {
    const upload = this.active.get(uploadId);
    if (!upload) throw new LibraryError("not-found");
    if (upload.fileName !== request.fileName || upload.totalBytes !== request.totalBytes)
      throw new LibraryError("conflict", String(upload.received));
    return upload;
  }

  private async begin(
    request: LibraryUploadRequest,
    format: LibraryFileFormat,
  ): Promise<ActiveUpload> {
    if (this.closed) throw new LibraryError("interrupted");
    if (request.offset !== 0) throw new LibraryError("conflict", "0");
    if (this.active.size + this.opening >= MAX_ACTIVE_UPLOADS) throw new LibraryError("busy");
    const id = randomUUID();
    const partialPath = join(this.uploadsDir(), `${id}.partial`);
    this.opening += 1;
    try {
      await mkdir(this.uploadsDir(), { recursive: true, mode: 0o700 });
      const upload: ActiveUpload = {
        id,
        fileName: request.fileName,
        format,
        totalBytes: request.totalBytes,
        received: 0,
        partialPath,
        handle: await open(partialPath, "wx", 0o600),
        hash: createHash("sha256"),
        busy: false,
        idleTimer: setTimeout(() => void this.discard(upload), IDLE_MS),
      };
      upload.idleTimer.unref();
      this.active.set(id, upload);
      return upload;
    } finally {
      this.opening -= 1;
    }
  }

  private async discard(upload: ActiveUpload): Promise<void> {
    if (!this.active.delete(upload.id)) return;
    clearTimeout(upload.idleTimer);
    await upload.handle.close().catch(() => undefined);
    await rm(upload.partialPath, { force: true }).catch(() => undefined);
  }

  /** 收尾逐个进行：两个同名文件同时传完时，后一个要看到前一个的登记结果。 */
  private finish(upload: ActiveUpload): Promise<LibraryImportItem> {
    const run = this.finishing.catch(() => undefined).then(() => this.store(upload));
    this.finishing = run;
    return run;
  }

  private async store(upload: ActiveUpload): Promise<LibraryImportItem> {
    if (!this.active.has(upload.id)) throw new LibraryError("interrupted");
    await upload.handle.close();
    const identity = {
      kind: "upload" as const,
      key: upload.fileName.normalize("NFC"),
      hash: upload.hash.digest("hex"),
    };
    const { existing, twins, missingIds } = await findRelated(this.database, identity);
    // 内容已经在库里且副本完好时不再存一份。
    const duplicate = twins.find(
      (row) => !missingIds.has(row.id) && (!existing || row.id === existing.id),
    );
    if (duplicate) {
      if (duplicate.id !== existing?.id) {
        const source = { ...identity, path: null, fileName: upload.fileName };
        const facts = { sizeBytes: upload.totalBytes, modifiedAt: Date.now() };
        await this.database.write((db) => noteDuplicate(db, duplicate.id, { ...source, ...facts }));
      }
      await this.discard(upload);
      return toImportItem(upload.fileName, { documentId: duplicate.id, outcome: "unchanged" });
    }
    const handedOver = existing && (await this.handOver(existing));
    const target = existing ?? twins[0] ?? null;
    const documentId = target?.id ?? randomUUID();
    const directory = join(this.filesDir(), documentId);
    const path = join(directory, storedName(upload.fileName));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await rename(upload.partialPath, path);
    const facts = await statFile(path);
    if (!facts) throw new LibraryError("file-not-found");
    const source: SourceFile = {
      ...identity,
      path,
      fileName: upload.fileName,
      format: upload.format,
      ...facts,
    };
    const registration = await this.database
      .write((db) => registerSource(db, source, { newId: documentId, missingIds, now: Date.now() }))
      .catch(async (error: unknown) => {
        if (!target) await this.removeStored(documentId).catch(() => undefined);
        throw error;
      });
    // 内容与另一份相同时没有单独收录，这里的副本不会再有人用。
    if (registration.documentId !== documentId)
      await this.removeStored(documentId).catch(() => undefined);
    if (handedOver) {
      const heir = await this.database.write((db) =>
        registerSource(db, handedOver.source, {
          newId: handedOver.documentId,
          missingIds: new Set(),
          now: Date.now(),
        }),
      );
      if (heir.documentId !== handedOver.documentId)
        await this.removeStored(handedOver.documentId).catch(() => undefined);
    }
    const replaced = target?.source_kind === "upload" ? target.source_path : null;
    if (replaced && replaced !== path) await rm(replaced, { force: true }).catch(() => undefined);
    await this.discard(upload);
    return toImportItem(upload.fileName, registration);
  }

  /** 同样的内容用别的名字也传过，当时没有另存；这份文档要换成新内容了，把旧内容留给那个名字。 */
  private async handOver(
    row: DocumentRow,
  ): Promise<{ documentId: string; source: SourceFile } | null> {
    const duplicates = await this.database.read((db) => duplicatesOf(db, row.id));
    const heir = duplicates.find(
      (item) => item.source_kind === "upload" && item.content_hash === row.content_hash,
    );
    if (!heir || !(await mayExist(row.source_path))) return null;
    const documentId = randomUUID();
    const directory = join(this.filesDir(), documentId);
    const path = join(directory, storedName(heir.file_name));
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await copyFile(row.source_path!, path);
    return {
      documentId,
      source: {
        kind: "upload",
        key: heir.source_key,
        path,
        fileName: heir.file_name,
        format: requireImportable(heir.file_name, heir.size_bytes),
        sizeBytes: heir.size_bytes,
        modifiedAt: (await statFile(path))?.modifiedAt ?? heir.modified_at,
        hash: heir.content_hash,
      },
    };
  }
}

/** 存放用的文件名：去掉 Windows 不允许的字符和保留名，过长时截断但保留扩展名。 */
function storedName(fileName: string): string {
  const extension = extname(fileName);
  let stem = fileName
    .slice(0, fileName.length - extension.length)
    .normalize("NFC")
    .replace(/[<>:"|?*]/gu, "_");
  if (/^(?:con|prn|aux|nul|com\d|lpt\d)$/iu.test(stem)) stem = `_${stem}`;
  const characters = Array.from(stem);
  while (Buffer.byteLength(characters.join("")) > MAX_STORED_NAME_BYTES) characters.pop();
  return `${characters.join("")}${extension}`;
}
