import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { chmod, mkdir, open, readdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { ConnectorError } from "@mcode/shared";
import { requestBytes } from "../../connectors/driverKit.js";
import { readTarball, readZip } from "./archive.js";
import { type DwsRelease, DWS_VERSION, releaseFor } from "./release.js";

const NPM_ORIGIN = "https://registry.npmjs.org";
const MEBIBYTE = 1024 * 1024;
const DOWNLOAD_TIMEOUT_MS = 8 * 60_000;
/** 说明文件等加起来不会超过这么多。 */
const OTHER_FILES_BYTES = 4 * MEBIBYTE;
/** 上次安装到一半就退出时留下的临时文件。 */
const STALE_FILE_MS = 60 * 60_000;
const DOCUMENTS = ["LICENSE", "NOTICE"];

export interface DwsToolOptions {
  toolsDirectory: string;
  fetch: typeof fetch;
  /** 默认 npm 官方源。 */
  npmOrigin?: string;
  /** 默认按这台电脑选；null 表示官方没有这个系统的版本。 */
  release?: DwsRelease | null;
}

/** 核对过的可执行文件；文件没变就不必每次启动都重新算 60 MB 的校验值。 */
const verified = new Map<string, string>();

/** 官方命令行工具的查找和安装。所有账号、所有进程共用一份。 */
export class DwsTool {
  private readonly directory: string;

  private constructor(
    private readonly options: DwsToolOptions,
    private readonly release: DwsRelease,
  ) {
    this.directory = join(options.toolsDirectory, `dws-${DWS_VERSION}-${release.platform}`);
  }

  /** 官方没有这个系统的版本，或系统缺少它依赖的运行库时，抛 tool-unavailable（unsupported）。 */
  static for(options: DwsToolOptions): DwsTool {
    const { release = releaseFor(`${process.platform}-${process.arch}`) } = options;
    if (!release || (release.loader && !existsSync(release.loader)))
      throw new ConnectorError("tool-unavailable", { detail: "unsupported" });
    return new DwsTool(options, release);
  }

  private get executable(): string {
    return join(this.directory, this.release.executable.name);
  }

  /** 已经装好时返回可执行文件的位置；没有装、装坏了都返回 null。 */
  async find(): Promise<string | null> {
    const path = this.executable;
    const file = await stat(path).catch(() => null);
    if (!file?.isFile()) return null;
    const fingerprint = `${file.ino}:${file.size}:${file.mtimeMs}`;
    if (verified.get(path) === fingerprint) return path;
    const { bytes, sha256 } = this.release.executable;
    if (file.size !== bytes || (await sha256Of(path)) !== sha256) return null;
    verified.set(path, fingerprint);
    return path;
  }

  /**
   * 已经装好就直接返回。取消时抛出 signal 的原因，什么都不留下。onProgress 是下载了多少，1 表示下完了、
   * 正在核对。
   */
  async install(signal: AbortSignal, onProgress?: (ratio: number) => void): Promise<string> {
    const existing = await this.find();
    if (existing) return existing;
    const files = await this.download(signal, onProgress);
    signal.throwIfAborted();
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o755 });
      await this.removeStaleFiles();
      const { name } = this.release.executable;
      // 可执行文件最后放：它在，说明其余的也在。
      for (const document of DOCUMENTS) await this.place(document, files.get(document)!, 0o644);
      await this.place(name, files.get(name)!, 0o755);
    } catch {
      throw new ConnectorError("tool-unavailable");
    }
    const installed = await this.find();
    if (!installed) throw new ConnectorError("tool-unavailable");
    return installed;
  }

  /** 从外到里逐层核对，全部对上才返回；到这里为止没有写过磁盘。 */
  private async download(
    signal: AbortSignal,
    onProgress?: (ratio: number) => void,
  ): Promise<Map<string, Buffer>> {
    const { archive, executable, packageSha512, platform } = this.release;
    const name = `dingtalk-workspace-cli-${platform}`;
    const url = `${this.options.npmOrigin ?? NPM_ORIGIN}/${name}/-/${name}-${DWS_VERSION}.tgz`;
    const maxBytes = archive.bytes + MEBIBYTE;
    const { status, body } = await requestBytes(this.options.fetch, url, {
      signal,
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
      maxBytes,
      // 分包比里面的归档只大一点点；真正下完之前不报 1。
      onProgress: (received) => onProgress?.(Math.min(received / archive.bytes, 0.99)),
    }).catch((error: unknown) => {
      // 比官方分包大，说明拿到的不是它。
      const tooLarge = error instanceof ConnectorError && error.code === "document-too-large";
      throw tooLarge ? new ConnectorError("tool-unavailable") : error;
    });
    if (status !== 200) throw new ConnectorError("tool-unavailable");
    onProgress?.(1);
    try {
      expectDigest("sha512", body, "base64", packageSha512);
      const packed = await readTarball(body, {
        allowed: [
          "package/package.json",
          "package/assets/checksums.txt",
          `package/assets/${archive.name}`,
        ],
        maxBytes,
      });
      const inner = packed.get(`package/assets/${archive.name}`);
      if (!inner) throw new Error("archive is missing");
      expectDigest("sha256", inner, "hex", archive.sha256);
      const read = archive.name.endsWith(".zip") ? readZip : readTarball;
      const files = await read(inner, {
        allowed: [executable.name, ...DOCUMENTS, "README.md", "CHANGELOG.md"],
        maxBytes: executable.bytes + OTHER_FILES_BYTES,
      });
      const program = files.get(executable.name);
      if (!program || DOCUMENTS.some((document) => !files.has(document)))
        throw new Error("archive is incomplete");
      expectDigest("sha256", program, "hex", executable.sha256);
      return files;
    } catch {
      throw new ConnectorError("tool-unavailable");
    }
  }

  /** 先写临时名再改名：别的进程看到的要么没有，要么是完整的；两边同时装，后一个换上同样的内容。 */
  private async place(name: string, data: Buffer, mode: number): Promise<void> {
    const temporary = join(this.directory, `.${randomUUID()}.tmp`);
    try {
      const file = await open(temporary, "wx", mode);
      try {
        await file.writeFile(data);
        await file.sync();
      } finally {
        await file.close();
      }
      await chmod(temporary, mode);
      await rename(temporary, join(this.directory, name));
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => undefined);
      // Windows 上另一个进程已经装好并运行着它，换不掉也不需要换。
      if (name === this.release.executable.name && (await this.find())) return;
      throw error;
    }
  }

  private async removeStaleFiles(): Promise<void> {
    for (const name of await readdir(this.directory)) {
      if (!name.endsWith(".tmp")) continue;
      const path = join(this.directory, name);
      const file = await stat(path).catch(() => null);
      if (file && Date.now() - file.mtimeMs > STALE_FILE_MS)
        await rm(path, { force: true }).catch(() => undefined);
    }
  }
}

function expectDigest(
  algorithm: "sha256" | "sha512",
  data: Uint8Array,
  encoding: "hex" | "base64",
  expected: string,
): void {
  if (createHash(algorithm).update(data).digest(encoding) !== expected)
    throw new Error("checksum mismatch");
}

async function sha256Of(path: string): Promise<string | null> {
  const hash = createHash("sha256");
  try {
    await pipeline(createReadStream(path, { highWaterMark: MEBIBYTE }), hash);
  } catch {
    return null;
  }
  return hash.digest("hex");
}
