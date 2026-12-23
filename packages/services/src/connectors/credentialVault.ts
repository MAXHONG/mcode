import { setTimeout as delay } from "node:timers/promises";
import { ConnectorError, isCredentialDecryptError } from "@mcode/shared";
import { withFileLock } from "@mcode/shared/node";
import {
  CONNECTOR_CREDENTIAL_PREFIX,
  type ICredentialService,
} from "#src/credential/credential.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { ConnectorSecrets } from "./driver.js";
import { failureFields } from "./failure.js";

export type ConnectorCredentials = Pick<ICredentialService, "load" | "save" | "delete">;

/** 持锁的一方可能正在向平台换新令牌，要等得比一次请求久。 */
const LOCK_WAIT_MS = 45_000;
const SAVE_RETRY_DELAYS_MS = [250, 1_000] as const;

/**
 * 连接凭证的唯一读写处。每个账号一把跨进程的文件锁：刷新令牌通常只能用一次，两个进程
 * 同时刷新会让平台把整组令牌作废。读不出来时一律报 credential-unavailable，不当作没有。
 */
export class CredentialVault {
  constructor(
    private readonly credentials: ConnectorCredentials,
    private readonly lockPath: (accountId: string) => string,
    private readonly logger: ServiceLogger,
  ) {}

  /** 登录前先确认凭据文件能用，免得用户扫完码才发现存不下。 */
  async assertUsable(): Promise<void> {
    await this.load("probe");
  }

  async read(accountId: string): Promise<ConnectorSecrets> {
    return parseSecrets(await this.loadRequired(accountId));
  }

  /**
   * 重新登录前读现有凭证，没有时返回 null。这一条单独解不开（换过加密密钥）也算没有：
   * 它已经无法恢复，而用户正要重新登录，不能因此永远卡住。
   */
  async readForSignIn(accountId: string): Promise<ConnectorSecrets | null> {
    try {
      const value = await this.load(accountId);
      return value === null ? null : parseSecrets(value);
    } catch (error) {
      if (error instanceof ConnectorError && isCredentialDecryptError(error.cause)) return null;
      throw error;
    }
  }

  /** 锁内重读、修改、落盘，之后才返回。 */
  update(
    accountId: string,
    change: (current: ConnectorSecrets) => ConnectorSecrets | Promise<ConnectorSecrets>,
  ): Promise<ConnectorSecrets> {
    return this.exclusively(accountId, async () => {
      const stored = await this.loadRequired(accountId);
      const next = await change(parseSecrets(stored));
      const value = JSON.stringify(next);
      if (value !== stored) await this.save(accountId, value);
      return next;
    });
  }

  /** 登录成功：新凭证按顶层键合并进去，没有出现的键不动。 */
  merge(accountId: string, secrets: ConnectorSecrets): Promise<void> {
    return this.exclusively(accountId, async () => {
      const current = await this.readForSignIn(accountId);
      await this.save(accountId, JSON.stringify({ ...current, ...secrets }));
    });
  }

  /** 取出并删除。读不出来的也要删掉，这时返回 null，没法再去平台撤销。 */
  take(accountId: string): Promise<ConnectorSecrets | null> {
    return this.exclusively(accountId, async () => {
      const secrets = await this.read(accountId).catch(() => null);
      await this.guard(() => this.credentials.delete(credentialKey(accountId)));
      return secrets;
    });
  }

  private exclusively<T>(accountId: string, task: () => Promise<T>): Promise<T> {
    let entered = false;
    return withFileLock(
      this.lockPath(accountId),
      () => {
        entered = true;
        return task();
      },
      { lockMaxWaitMs: LOCK_WAIT_MS },
    ).catch((error: unknown) => {
      // 没拿到锁：另一个进程卡住了，或目录写不进去。任务自己的错误原样抛出。
      if (entered) throw error;
      throw this.unavailable(error);
    });
  }

  private async loadRequired(accountId: string): Promise<string> {
    const value = await this.load(accountId);
    if (value === null) throw new ConnectorError("signed-out");
    return value;
  }

  private load(accountId: string): Promise<string | null> {
    return this.guard(() => this.credentials.load(credentialKey(accountId)));
  }

  /** 平台换发新令牌后旧的可能已经作废，写不进去就等于掉线，因此多试几次。 */
  private async save(accountId: string, value: string): Promise<void> {
    for (const wait of SAVE_RETRY_DELAYS_MS) {
      try {
        return await this.credentials.save(credentialKey(accountId), value);
      } catch (error) {
        this.logger.warn(undefined, "connector credential not saved, retrying", {
          account: accountId,
          ...failureFields(error),
        });
        await delay(wait);
      }
    }
    await this.guard(() => this.credentials.save(credentialKey(accountId), value));
  }

  private async guard<T>(task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } catch (error) {
      throw this.unavailable(error);
    }
  }

  private unavailable(error: unknown): ConnectorError {
    this.logger.warn(undefined, "connector credential unavailable", failureFields(error));
    const failure = new ConnectorError("credential-unavailable");
    failure.cause = error;
    return failure;
  }
}

function credentialKey(accountId: string): string {
  return `${CONNECTOR_CREDENTIAL_PREFIX}${accountId}`;
}

function parseSecrets(value: string): ConnectorSecrets {
  try {
    const secrets: unknown = JSON.parse(value);
    if (secrets && typeof secrets === "object" && !Array.isArray(secrets))
      return secrets as ConnectorSecrets;
  } catch {
    // 和下面一样处理。
  }
  throw new ConnectorError("credential-unavailable");
}
