import type { Readable } from "node:stream";
import { LibraryError } from "@mcode/shared";
import yauzl from "yauzl";
import { asBuffer, type FileSource } from "../fileSource.js";

const MEBIBYTE = 1024 * 1024;
const MAX_ENTRIES = 10_000;
const MAX_PART_BYTES = 256 * MEBIBYTE;
const MAX_TOTAL_BYTES = 512 * MEBIBYTE;

export interface ZipPackage {
  readonly names: ReadonlySet<string>;
  /** 逐块读取一个部件；部件不存在时返回 null。提前退出循环会停止解压。 */
  read(name: string): AsyncIterable<Uint8Array> | null;
  close(): void;
}

function listEntries(zip: yauzl.ZipFile): Promise<Map<string, yauzl.Entry>> {
  return new Promise((resolve, reject) => {
    const entries = new Map<string, yauzl.Entry>();
    zip.on("error", reject);
    zip.on("end", () => resolve(entries));
    zip.on("entry", (entry: yauzl.Entry) => {
      if (entry.generalPurposeBitFlag & 1) {
        reject(new LibraryError("file-encrypted"));
        return;
      }
      // 同名部件由不同软件打开会读到不同内容，不猜哪一份是真的。
      if (entries.has(entry.fileName) || entries.size >= MAX_ENTRIES) {
        reject(new LibraryError("file-corrupt"));
        return;
      }
      entries.set(entry.fileName, entry);
      zip.readEntry();
    });
    zip.readEntry();
  });
}

function openStream(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<Readable> {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => (error ? reject(error) : resolve(stream!)));
  });
}

/**
 * 没有压缩的部件由 yauzl 直接给出文件读取流，它在 Node 24 里既不发 end 也不发 close，
 * 用 for await 会一直等下去。这里按声明的字节数收完为止；yauzl 不会读出这个范围。
 */
async function* storedChunks(stream: Readable, entry: yauzl.Entry): AsyncGenerator<Uint8Array> {
  let rest = entry.compressedSize;
  try {
    while (rest > 0) {
      const chunk = await new Promise<Uint8Array>((resolve, reject) => {
        const settle = () => {
          stream.pause();
          stream.off("data", onData).off("error", onError);
        };
        const onData = (data: Uint8Array) => {
          settle();
          resolve(data);
        };
        const onError = (error: Error) => {
          settle();
          reject(error);
        };
        stream.on("error", onError).on("data", onData).resume();
      });
      rest -= chunk.length;
      yield chunk;
    }
  } finally {
    // 提前停止时 yauzl 会以错误事件通知，不需要处理。
    stream.on("error", () => {});
    stream.destroy();
  }
}

/** 打开 docx、xlsx 的 zip 包。只按名字读需要的部件，不写磁盘。 */
export async function openZipPackage(source: FileSource): Promise<ZipPackage> {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) => {
    const options = { lazyEntries: true, autoClose: false, validateEntrySizes: true };
    const opened = (error: Error | null, value?: yauzl.ZipFile) =>
      error ? reject(error) : resolve(value!);
    if ("bytes" in source) yauzl.fromBuffer(asBuffer(source.bytes), options, opened);
    else yauzl.open(source.filePath, options, opened);
  });
  let entries: Map<string, yauzl.Entry>;
  try {
    entries = await listEntries(zip);
  } catch (error) {
    zip.close();
    throw error;
  }
  let total = 0;
  async function* readEntry(entry: yauzl.Entry): AsyncGenerator<Uint8Array> {
    let size = 0;
    const stream = await openStream(zip, entry);
    const chunks = entry.compressionMethod === 0 ? storedChunks(stream, entry) : stream;
    for await (const chunk of chunks) {
      const bytes = chunk as Uint8Array;
      size += bytes.length;
      total += bytes.length;
      // 文件里声明的大小可以伪造，只按实际解出的字节计数。
      if (size > MAX_PART_BYTES || total > MAX_TOTAL_BYTES) {
        throw new LibraryError("file-too-large");
      }
      yield bytes;
    }
  }
  return {
    names: new Set(entries.keys()),
    read(name) {
      const entry = entries.get(name);
      return entry ? readEntry(entry) : null;
    },
    close: () => zip.close(),
  };
}
