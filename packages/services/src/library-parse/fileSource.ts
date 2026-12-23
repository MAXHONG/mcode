import { open } from "node:fs/promises";
import { LIBRARY_LIMITS, LibraryError, type LibraryFileFormat } from "@mcode/shared";

const OLE_HEADER = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const ZIP_HEADER = [0x50, 0x4b, 0x03, 0x04];
/** PDF 规范允许文件头前有少量其他内容。 */
const HEAD_BYTES = 1024;

/** 一个文件：在本机磁盘上，或者整份已经在内存里。 */
export type FileSource = { filePath: string } | { bytes: Uint8Array };
export type PlainFormat = Exclude<LibraryFileFormat, "docx" | "xlsx" | "pdf">;
/** 按内容认定的种类；zip 里是 Word 还是 Excel 要读包内关系才知道。 */
export type FileKind = "zip" | "pdf" | PlainFormat;

interface OpenedFile {
  size: number;
  head(): Promise<Buffer>;
  readAll(): Promise<Buffer>;
}

function startsWith(head: Buffer, signature: readonly number[]): boolean {
  return signature.every((byte, index) => head[index] === byte);
}

function readError(error: unknown): LibraryError {
  if (error instanceof LibraryError) return error;
  const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
  return new LibraryError(missing ? "file-not-found" : "file-unreadable");
}

/** 不复制内容。 */
export function asBuffer({ buffer, byteOffset, byteLength }: Uint8Array): Buffer {
  return Buffer.from(buffer, byteOffset, byteLength);
}

async function withFile<T>(source: FileSource, run: (file: OpenedFile) => Promise<T>): Promise<T> {
  if ("bytes" in source) {
    const bytes = asBuffer(source.bytes);
    return run({
      size: bytes.length,
      head: async () => bytes.subarray(0, HEAD_BYTES),
      readAll: async () => bytes,
    });
  }
  try {
    const file = await open(source.filePath, "r");
    try {
      const stat = await file.stat();
      if (!stat.isFile()) throw new LibraryError("file-unreadable");
      return await run({
        size: stat.size,
        head: async () => {
          const head = Buffer.alloc(HEAD_BYTES);
          const { bytesRead } = await file.read(head, 0, HEAD_BYTES, 0);
          return head.subarray(0, bytesRead);
        },
        readAll: () => file.readFile(),
      });
    } finally {
      await file.close();
    }
  } catch (error) {
    throw readError(error);
  }
}

export function readWholeFile(source: FileSource): Promise<Buffer> {
  return withFile(source, (file) => file.readAll());
}

/**
 * 按文件头判断种类，不相信扩展名；同时检查大小。
 * 加密的 docx、xlsx 和老格式都是 OLE 文件，前者的目录里有 EncryptedPackage。
 */
export function inspectFile(source: FileSource, format: LibraryFileFormat): Promise<FileKind> {
  return withFile(source, async (file) => {
    if (file.size === 0) throw new LibraryError("file-empty");
    if (file.size > LIBRARY_LIMITS.maxFileBytes) throw new LibraryError("file-too-large");
    const head = await file.head();
    if (startsWith(head, OLE_HEADER)) {
      const encrypted = (await file.readAll()).includes(Buffer.from("EncryptedPackage", "utf16le"));
      throw new LibraryError(encrypted ? "file-encrypted" : "format-legacy");
    }
    // RTF 常被改名成 .doc、.docx，同样需要另存。
    if (head.toString("latin1", 0, 5) === "{\\rtf") throw new LibraryError("format-legacy");
    if (startsWith(head, ZIP_HEADER)) return "zip";
    const pdfOffset = head.indexOf("%PDF-");
    if (pdfOffset === 0 || (pdfOffset > 0 && format === "pdf")) return "pdf";
    if (format === "docx" || format === "xlsx" || format === "pdf") {
      throw new LibraryError("file-corrupt");
    }
    if (file.size > LIBRARY_LIMITS.maxTextFileBytes) throw new LibraryError("file-too-large");
    return format;
  });
}
