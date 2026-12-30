/**
 * 插件包的 zip 读写。同样的文件永远得到同样的字节：固定时间、按路径排序、不压缩。
 *
 * 不压缩是因为 deflate 的输出随 zlib 版本和 CPU 指令集变化：换一台构建机，内容没变的插件
 * 也会算出另一个哈希，被当成“同一版本换了内容”而发不出去。插件只有几百 KB，不值得冒这个险。
 */
import { crc32 } from "node:zlib";

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
/** 1980-01-01 00:00，zip 能表示的最早时间。 */
const DOS_DATE = 0x21;
const REGULAR_FILE_0644 = (0o100644 << 16) >>> 0;

/** files 是 Map<相对路径, Buffer>，路径只能是 ASCII（见 plugin-files.mjs）。 */
export function createZip(files) {
  const entries = [...files].sort(([a], [b]) => (a < b ? -1 : 1));
  const body = [];
  const directory = [];
  let offset = 0;
  for (const [path, data] of entries) {
    const name = Buffer.from(path, "ascii");
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(LOCAL, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(DOS_DATE, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(CENTRAL, 0);
    // 高字节 3 表示 Unix，解压程序才会按 externalFileAttributes 判断文件类型。
    central.writeUInt16LE((3 << 8) | 20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(DOS_DATE, 14);
    central.writeUInt32LE(checksum, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(REGULAR_FILE_0644, 38);
    central.writeUInt32LE(offset, 42);
    body.push(local, name, data);
    directory.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const directoryBytes = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directoryBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, directoryBytes, end]);
}

/**
 * 只读 createZip 写出的 zip。重新打包后必须和原来逐字节相同，所以不会出现
 * “这里看到的是一份内容，别的解压程序解出来是另一份”。
 */
export function readZip(bytes) {
  const files = new Map();
  let offset = 0;
  while (offset + 30 <= bytes.length && bytes.readUInt32LE(offset) === LOCAL) {
    const size = bytes.readUInt32LE(offset + 18);
    const start = offset + 30 + bytes.readUInt16LE(offset + 26);
    files.set(bytes.toString("ascii", offset + 30, start), bytes.subarray(start, start + size));
    offset = start + size;
  }
  if (!createZip(files).equals(bytes)) throw new Error("zip 不是由本仓库的构建脚本生成的");
  return files;
}
