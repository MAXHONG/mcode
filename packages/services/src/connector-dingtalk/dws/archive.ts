import type { Readable } from "node:stream";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import yauzl from "yauzl";

/**
 * 只认事先列好的条目：名字不在清单里、重复、是链接或超过总大小的归档整个拒绝，因此也不会有路径穿越。
 * 归档的校验值已经核对过，这里防的是以后换版本时内容变了却没人发现。
 */
export interface ArchiveLimits {
  allowed: readonly string[];
  /** 解开之后的总大小。 */
  maxBytes: number;
}

const BLOCK = 512;
const unzip = promisify(gunzip);

export async function readTarball(
  archive: Uint8Array,
  { allowed, maxBytes }: ArchiveLimits,
): Promise<Map<string, Buffer>> {
  const tar = await unzip(archive, { maxOutputLength: maxBytes });
  const files = new Map<string, Buffer>();
  let offset = 0;
  while (offset + BLOCK <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (header.every((byte) => byte === 0)) return files;
    verifyChecksum(header);
    const name = entryName(header);
    const size = octal(header, 124, 12);
    const type = String.fromCharCode(header[156] || 0x30);
    offset += BLOCK;
    if (type === "5" && name === "") continue;
    if (type !== "0") throw new Error("unexpected archive entry type");
    if (offset + size > tar.length) throw new Error("archive entry is truncated");
    addFile(files, allowed, name, tar.subarray(offset, offset + size));
    offset += Math.ceil(size / BLOCK) * BLOCK;
  }
  throw new Error("archive has no end marker");
}

function entryName(header: Buffer): string {
  const prefix = text(header, 345, 155);
  const name = text(header, 0, 100);
  return (prefix ? `${prefix}/${name}` : name).replace(/^\.\//u, "");
}

function text(header: Buffer, start: number, length: number): string {
  const field = header.subarray(start, start + length);
  const end = field.indexOf(0);
  return field.subarray(0, end === -1 ? length : end).toString("utf8");
}

function octal(header: Buffer, start: number, length: number): number {
  const digits = text(header, start, length).trim();
  if (!/^[0-7]+$/u.test(digits)) throw new Error("archive header is damaged");
  return Number.parseInt(digits, 8);
}

/** 校验和按“这个字段全是空格”计算。 */
function verifyChecksum(header: Buffer): void {
  let sum = 0;
  for (const [index, byte] of header.entries()) sum += index >= 148 && index < 156 ? 0x20 : byte;
  if (sum !== octal(header, 148, 8)) throw new Error("archive header is damaged");
}

function addFile(
  files: Map<string, Buffer>,
  allowed: readonly string[],
  name: string,
  data: Buffer,
): void {
  if (!allowed.includes(name) || files.has(name)) throw new Error("unexpected archive entry");
  files.set(name, data);
}

const LINK = 0o120000;
const TYPE_MASK = 0o170000;

export async function readZip(
  archive: Uint8Array,
  { allowed, maxBytes }: ArchiveLimits,
): Promise<Map<string, Buffer>> {
  const zip = await openZip(archive);
  try {
    const entries = await listEntries(zip);
    const files = new Map<string, Buffer>();
    let total = 0;
    for (const entry of entries) {
      const mode = entry.externalFileAttributes >>> 16;
      if ((mode & TYPE_MASK) === LINK) throw new Error("unexpected archive entry type");
      total += entry.uncompressedSize;
      if (total > maxBytes) throw new Error("archive is too large");
      if (!allowed.includes(entry.fileName)) throw new Error("unexpected archive entry");
      addFile(files, allowed, entry.fileName, await readEntry(zip, entry));
    }
    return files;
  } finally {
    zip.close();
  }
}

function openZip(archive: Uint8Array): Promise<yauzl.ZipFile> {
  const bytes = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength);
  // validateEntrySizes 保证解出的字节不会超过声明的大小，上面才可以按声明的大小累计。
  const options = { lazyEntries: true, autoClose: false, validateEntrySizes: true };
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(bytes, options, (error, zip) => (error ? reject(error) : resolve(zip)));
  });
}

function listEntries(zip: yauzl.ZipFile): Promise<yauzl.Entry[]> {
  return new Promise((resolve, reject) => {
    const entries: yauzl.Entry[] = [];
    zip.on("error", reject);
    zip.on("end", () => resolve(entries));
    zip.on("entry", (entry: yauzl.Entry) => {
      entries.push(entry);
      zip.readEntry();
    });
    zip.readEntry();
  });
}

async function readEntry(zip: yauzl.ZipFile, entry: yauzl.Entry): Promise<Buffer> {
  const stream = await new Promise<Readable>((resolve, reject) => {
    zip.openReadStream(entry, (error, value) => (error ? reject(error) : resolve(value)));
  });
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}
