import { constants } from "node:fs";
import { type FileHandle, lstat, open, realpath, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { ConnectorError } from "@mcode/shared";
import { connectorFailed } from "./faults.js";
import { PROTOCOL_LIMITS } from "./limits.js";

/** 不跟随符号链接，也不会卡在管道上。Windows 没有这两个标志，打开以后再核对一次。 */
const READ_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);

/**
 * 连接器把大文件写进私有目录，只告诉我们相对路径。读出内容，不管成不成功都删掉。
 * 路径由它给出：指向目录外、是符号链接或者不是普通文件的都不读，目录外的也绝不删。
 */
export async function takeDeliveredFile(directory: string, path: string): Promise<Uint8Array> {
  const target = await locate(directory, path);
  try {
    return await read(target);
  } finally {
    await rm(target, { force: true }).catch(() => undefined);
  }
}

/** 取消之后才送来的文件，没有人要了。 */
export async function discardDeliveredFile(directory: string, path: string): Promise<void> {
  await takeDeliveredFile(directory, path).catch(() => undefined);
}

/** 中间的某一级目录可能是链接，因此读和删之前都换成真实路径再核对。 */
async function locate(directory: string, path: string): Promise<string> {
  const target = join(directory, path);
  if (isAbsolute(path) || !isInside(directory, target)) throw connectorFailed("invalid-output");
  const parent = await realpath(dirname(target)).catch(() => {
    throw connectorFailed("invalid-output");
  });
  const real = join(parent, basename(target));
  if (!isInside(directory, real)) throw connectorFailed("invalid-output");
  return real;
}

async function read(target: string): Promise<Uint8Array> {
  let file: FileHandle;
  try {
    file = await open(target, READ_FLAGS);
  } catch {
    throw connectorFailed("invalid-output");
  }
  try {
    const info = await file.stat({ bigint: true });
    if (!info.isFile() || !(await lstat(target)).isFile()) throw connectorFailed("invalid-output");
    const { maxFileBytes } = PROTOCOL_LIMITS;
    if (info.size > maxFileBytes) throw new ConnectorError("document-too-large");
    const bytes = new Uint8Array(Number(info.size));
    let length = 0;
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    return bytes.subarray(0, length);
  } finally {
    await file.close();
  }
}

function isInside(directory: string, target: string): boolean {
  const path = relative(directory, target);
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}
