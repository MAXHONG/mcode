import { randomUUID } from "node:crypto";
import { mkdir, open, readdir, rm, stat } from "node:fs/promises";
import { join, posix } from "node:path";
import { ConnectorError } from "./connectorError.js";

/** 交给 Mcode 读的临时文件都放在私有目录的这个文件夹里，由 Mcode 读完删除。 */
const FOLDER = "handoff";
/** 正常情况几秒内就读走；更早的是上次进程被结束时留下的。 */
const LEFTOVER_MS = 60 * 60_000;

export interface HandoffFile {
  /** 相对私有目录，始终用正斜杠。 */
  path: string;
  sizeBytes: number;
}

/** 边收边写，超过上限或中途失败时不留半个文件。 */
export async function writeHandoff(
  directory: string,
  chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  options: { maxBytes: number; signal: AbortSignal },
): Promise<HandoffFile> {
  options.signal.throwIfAborted();
  await mkdir(join(directory, FOLDER), { recursive: true, mode: 0o700 });
  const name = randomUUID();
  const target = join(directory, FOLDER, name);
  const file = await open(target, "wx", 0o600);
  let sizeBytes = 0;
  try {
    for await (const chunk of chunks) {
      sizeBytes += chunk.byteLength;
      if (sizeBytes > options.maxBytes) throw new ConnectorError("document-too-large");
      await file.writeFile(chunk);
    }
    // 已经取消的请求没有人来读这个文件。
    options.signal.throwIfAborted();
    await file.close();
  } catch (error) {
    await file.close().catch(() => undefined);
    await discardHandoff(directory, posix.join(FOLDER, name));
    throw error;
  }
  return { path: posix.join(FOLDER, name), sizeBytes };
}

export async function discardHandoff(directory: string, path: string): Promise<void> {
  await rm(join(directory, path), { force: true }).catch(() => undefined);
}

/** 启动时清理。同一个账号可能有两个 Mcode 在用，刚写的不能动。 */
export async function removeLeftovers(directory: string): Promise<void> {
  const folder = join(directory, FOLDER);
  const names = await readdir(folder).catch(() => []);
  for (const name of names) {
    const info = await stat(join(folder, name)).catch(() => null);
    if (info?.isFile() && info.mtimeMs < Date.now() - LEFTOVER_MS)
      await rm(join(folder, name), { force: true }).catch(() => undefined);
  }
}
