import { readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { atomicWritePrivateTextFile } from "@mcode/shared/node";
import { z } from "zod";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { failureFields } from "../failure.js";
import { readStartedAt } from "./processIdentity.js";

const recordSchema = z.object({
  startedAt: z.string().min(1),
  owner: z.object({ pid: z.int().positive(), startedAt: z.string().min(1) }),
});

const GONE_POLL_MS = 20;
const GONE_WAIT_MS = 1_000;

/**
 * 记下正在运行的连接器进程。Mcode 被强制结束时，连接器多半会跟着退出；正忙得停不下来的不会，它还
 * 拿着账号的令牌和目录，下次启动、再用到账号之前要先结束它。
 *
 * 每个进程一个文件，放在连接器写不到的地方。只有编号和开始时间都一致、启动它的那个 Mcode 又确实
 * 不在了，才结束它。Windows 上子进程会随 Mcode 一起被系统结束，查不到开始时间，也就什么都不记。
 */
export class ProcessLedger {
  /** 本进程是什么时候开始的，不会变。 */
  private self: string | null = null;

  constructor(
    /** 用户可以更换数据目录，因此每次用到时再求值。 */
    private readonly directory: () => string,
    private readonly logger: ServiceLogger,
  ) {}

  /** 记不下来不影响运行。 */
  async add(pid: number): Promise<void> {
    try {
      this.self ??= await readStartedAt(process.pid);
      const startedAt = await readStartedAt(pid);
      if (!startedAt || !this.self) return;
      const record = { startedAt, owner: { pid: process.pid, startedAt: this.self } };
      await atomicWritePrivateTextFile(this.fileOf(pid), `${JSON.stringify(record)}\n`);
    } catch (error) {
      this.logger.warn(undefined, "connector plugin process not recorded", failureFields(error));
    }
  }

  async remove(pid: number): Promise<void> {
    await rm(this.fileOf(pid), { force: true }).catch(() => undefined);
  }

  /** 结束已经不在的 Mcode 留下的进程。从来没有用过插件连接器时，只看一眼目录在不在。 */
  async sweep(): Promise<void> {
    const names = await readdir(this.directory()).catch(() => []);
    await Promise.all(
      names.map(async (name) => {
        const pid = Number(/^(\d+)\.json$/u.exec(name)?.[1]);
        if (!pid) return;
        try {
          await this.settle(pid);
        } catch (error) {
          this.logger.warn(undefined, "connector plugin leftover not stopped", {
            pid,
            ...failureFields(error),
          });
        }
      }),
    );
  }

  private async settle(pid: number): Promise<void> {
    const text = await readFile(this.fileOf(pid), "utf8").catch(() => null);
    if (text === null) return;
    const record = parse(text);
    if (record) {
      const { owner, startedAt } = record;
      if ((await readStartedAt(owner.pid)) === owner.startedAt) return;
      if ((await readStartedAt(pid)) === startedAt) {
        process.kill(pid, "SIGKILL");
        this.logger.warn(undefined, "connector plugin left by an earlier run stopped", { pid });
        for (let waited = 0; waited < GONE_WAIT_MS; waited += GONE_POLL_MS) {
          if ((await readStartedAt(pid)) !== startedAt) break;
          await delay(GONE_POLL_MS);
        }
      }
    }
    await this.remove(pid);
  }

  private fileOf(pid: number): string {
    return join(this.directory(), `${pid}.json`);
  }
}

function parse(text: string): z.infer<typeof recordSchema> | null {
  try {
    return recordSchema.safeParse(JSON.parse(text)).data ?? null;
  } catch {
    return null;
  }
}
