import { lstat, readdir, rename, rm, utimes } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ConnectorError } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { failureFields } from "./failure.js";

const PENDING = "pending-";
const PREVIOUS = "previous-";
const ACCOUNT_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
/** Windows 上刚结束的工具还会占着文件一小会儿。 */
const BUSY_RETRY_DELAYS_MS = [100, 400, 1_000];
const BUSY = new Set(["EPERM", "EBUSY", "EACCES"]);

/**
 * 官方工具自己保存登录信息的目录，每个账号一个；内容由驱动决定，这里只管改名和删除。
 * 没有用到这种工具时不建任何目录。
 */
export class AccountDirectories {
  constructor(
    private readonly dataDir: () => string,
    private readonly logger: ServiceLogger,
  ) {}

  /** 所有账号共用的官方工具。 */
  get tools(): string {
    return join(this.dataDir(), "tools");
  }

  account(accountId: string): string {
    return join(this.root(), accountId);
  }

  pending(loginId: string): string {
    return join(this.root(), `${PENDING}${loginId}`);
  }

  /** 驱动没有用到目录时不会建。 */
  isUsed(path: string): Promise<boolean> {
    return exists(path);
  }

  /** 登录可能要好几分钟，别的进程靠这个时间判断临时目录还有没有人用。 */
  async touch(path: string): Promise<void> {
    const now = new Date();
    await utimes(path, now, now).catch(() => undefined);
  }

  /**
   * 登录成功后把临时目录改名成账号的，再执行 commit。原来的先挪开，任何一步失败都放回去，
   * 都成功了才删。
   */
  async adopt(pending: string, accountId: string, commit: () => Promise<void>): Promise<void> {
    const target = this.account(accountId);
    const previous = join(this.root(), `${PREVIOUS}${accountId}`);
    let replaced = false;
    try {
      if (await exists(previous)) await this.recover(previous, accountId);
      replaced = await exists(target);
      if (replaced) await move(target, previous);
    } catch (error) {
      throw this.unavailable(error);
    }
    let adopted = false;
    try {
      await move(pending, target).catch((error: unknown) => {
        throw this.unavailable(error);
      });
      adopted = true;
      await commit();
    } catch (error) {
      // 新的挪回临时目录，由登录流程删除：在这里直接删，删到一半出错，原来的就放不回来了。
      if (adopted) await this.putBack(target, pending);
      if (replaced) await this.putBack(previous, target);
      throw error;
    }
    await this.discard(previous);
  }

  /** 删不掉的留给 cleanUp。 */
  async discard(path: string): Promise<void> {
    try {
      await rm(path, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (error) {
      this.logger.warn(undefined, "connector directory not deleted", failureFields(error));
    }
  }

  /** 清掉没有完成的登录、退出时没删掉的目录；换到一半程序退出的，放回原来的。 */
  async cleanUp(minAgeMs: number, isEnded: (accountId: string) => Promise<boolean>): Promise<void> {
    const names = await readdir(this.root()).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const name of names) {
      const path = join(this.root(), name);
      const info = await lstat(path).catch(() => null);
      // 刚动过的可能正在登录或正在换上，也可能是别的进程的。
      if (!info || Math.abs(Date.now() - info.ctimeMs) < minAgeMs) continue;
      if (name.startsWith(PREVIOUS)) await this.recover(path, name.slice(PREVIOUS.length));
      else if (name.startsWith(PENDING) || (ACCOUNT_ID.test(name) && (await isEnded(name))))
        await this.discard(path);
    }
  }

  private async recover(previous: string, accountId: string): Promise<void> {
    const target = this.account(accountId);
    if (await exists(target)) await this.discard(previous);
    else await this.putBack(previous, target);
  }

  private async putBack(from: string, to: string): Promise<void> {
    await move(from, to).catch((error: unknown) => this.unavailable(error));
  }

  private root(): string {
    return join(this.dataDir(), "accounts");
  }

  private unavailable(error: unknown): ConnectorError {
    this.logger.warn(undefined, "connector directory not replaced", failureFields(error));
    return new ConnectorError("credential-unavailable");
  }
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

async function move(from: string, to: string): Promise<void> {
  for (const wait of BUSY_RETRY_DELAYS_MS) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (!BUSY.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
      await delay(wait);
    }
  }
  await rename(from, to);
}
