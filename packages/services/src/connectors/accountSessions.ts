import { setTimeout as delay } from "node:timers/promises";
import { ConnectorError, type ConnectorGrantState } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import {
  type AccountRow,
  expireAccount,
  holdAccount,
  isThrottled,
  recordGrants,
  requireSignedIn,
} from "./accountStore.js";
import type { CredentialVault } from "./credentialVault.js";
import type { ConnectorsDatabase } from "./database.js";
import type {
  ConnectorContext,
  ConnectorDocuments,
  ConnectorDriver,
  ConnectorSecrets,
  ConnectorSecretStore,
  ConnectorSession,
} from "./driver.js";
import { driverLogger, failureFields } from "./failure.js";
import { trustedRetryAt } from "./schedule.js";
import type { UsageMeter } from "./usageMeter.js";

/** 驱动收尾（例如结束官方服务的会话）最多等这么久，之后切断它的全部请求。 */
const CLOSE_GRACE_MS = 1_000;
const GRANT_STATES = new Set(["granted", "missing", "pending-review", "expired"]);

interface AccountSessionsDependencies {
  drivers: ReadonlyMap<string, ConnectorDriver>;
  database: ConnectorsDatabase;
  vault: CredentialVault;
  usage: UsageMeter;
  context: Pick<ConnectorContext, "fetch" | "now" | "appVersion">;
  logger: ServiceLogger;
  onChanged(): void;
  /** 使用中发现某项授权恢复了，例如管理员刚审核通过。 */
  onGrantRestored(account: { connector: string; accountId: string }): Promise<void>;
}

interface OpenSession {
  revision: number;
  session: ConnectorSession;
  controller: AbortController;
  /** 正在修改凭证（多半是刷新令牌）的操作。 */
  updates: Set<Promise<unknown>>;
}

/** 每个账号在本进程只有一个会话，用到时才打开；换过凭证后自动换新的。 */
export class AccountSessions {
  private readonly sessions = new Map<string, OpenSession>();

  constructor(private readonly deps: AccountSessionsDependencies) {}

  /** 用账号读文档。驱动的失败原样抛出；其中登录失效、限流会同时记到账号上。 */
  async documents<T>(
    accountId: string,
    run: (documents: ConnectorDocuments, account: AccountRow) => Promise<T>,
  ): Promise<T> {
    const row = await this.deps.database.read((db) => requireSignedIn(db, accountId), null);
    if (!row) throw new ConnectorError("not-found");
    const entry = this.sessionOf(row);
    if (!entry.session.documents) throw new ConnectorError("invalid-request");
    try {
      return await run(entry.session.documents, row);
    } catch (error) {
      if (error instanceof ConnectorError)
        await this.recordFailure(row, error).catch((failure: unknown) =>
          this.deps.logger.warn(undefined, "connector failure not saved", {
            account: accountId,
            ...failureFields(failure),
          }),
        );
      throw error;
    }
  }

  /** 账号已经退出、移除或在别的进程换过凭证时，关掉用旧凭证打开的会话。 */
  closeOutdated(rows: readonly AccountRow[]): void {
    const current = new Map(rows.map((row) => [row.id, row]));
    for (const [accountId, entry] of this.sessions) {
      const row = current.get(accountId);
      if (row?.state !== "signed-in" || row.credential_revision !== entry.revision)
        void this.close(accountId);
    }
  }

  async close(accountId: string): Promise<void> {
    const entry = this.sessions.get(accountId);
    if (!entry) return;
    this.sessions.delete(accountId);
    // 刷新令牌的请求发出去以后旧令牌可能已经作废，必须等新令牌落盘，不能中途切断。
    await Promise.allSettled(entry.updates);
    await closeSession(entry.session, entry.controller);
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map((accountId) => this.close(accountId)));
  }

  /** 凭证已经从本机删除之后，用取出来的这一份去平台撤销授权。 */
  async revoke(row: AccountRow, secrets: ConnectorSecrets, timeoutMs: number): Promise<void> {
    const driver = this.deps.drivers.get(row.connector_id);
    if (!driver) return;
    const { logger } = this.deps;
    const scope = { connector: row.connector_id, account: row.id };
    const controller = new AbortController();
    let current = secrets;
    const session = driver.open({
      ...this.deps.context,
      fetch: this.fetchFor(row.id, controller.signal),
      logger: driverLogger(logger, scope),
      signal: controller.signal,
      accountId: row.id,
      secrets: {
        read: async () => current,
        update: async (change) => (current = await change(current)),
      },
      reportGrants: () => undefined,
    });
    try {
      const revoked = await Promise.race([
        session.revoke(),
        delay(timeoutMs, null, { ref: false }),
      ]);
      logger.info(undefined, "connector authorization revoked", {
        ...scope,
        outcome: revoked === null ? "timeout" : revoked ? "revoked" : "unsupported",
      });
    } catch (error) {
      // 本机已经退出，平台那边没撤销成功只能由用户自己处理，界面有说明。
      logger.warn(undefined, "connector revoke failed", { ...scope, ...failureFields(error) });
    } finally {
      await closeSession(session, controller);
    }
  }

  private sessionOf(row: AccountRow): OpenSession {
    const existing = this.sessions.get(row.id);
    if (existing?.revision === row.credential_revision) return existing;
    if (existing) void this.close(row.id);
    const driver = this.deps.drivers.get(row.connector_id);
    if (!driver) throw new ConnectorError("not-found");
    const controller = new AbortController();
    const updates = new Set<Promise<unknown>>();
    const session = driver.open({
      ...this.deps.context,
      fetch: this.fetchFor(row.id, controller.signal),
      logger: driverLogger(this.deps.logger, { connector: row.connector_id, account: row.id }),
      signal: controller.signal,
      accountId: row.id,
      secrets: this.secretsFor(row.id, updates),
      reportGrants: (states) => this.reportGrants(row, driver, states),
    });
    const entry = { revision: row.credential_revision, session, controller, updates };
    this.sessions.set(row.id, entry);
    return entry;
  }

  private secretsFor(accountId: string, updates: Set<Promise<unknown>>): ConnectorSecretStore {
    const { vault } = this.deps;
    return {
      read: () => vault.read(accountId),
      update(change) {
        const update = vault.update(accountId, change);
        updates.add(update);
        void update.catch(() => undefined).finally(() => updates.delete(update));
        return update;
      },
    };
  }

  /** 计入本月次数；会话关闭后，不管驱动有没有响应 signal，都不能再发出请求。 */
  private fetchFor(accountId: string, signal: AbortSignal): typeof fetch {
    const { usage, context } = this.deps;
    return async (input, init) => {
      signal.throwIfAborted();
      usage.count(accountId);
      const own = init?.signal ?? (input instanceof Request ? input.signal : null);
      return context.fetch(input, {
        ...init,
        signal: own ? AbortSignal.any([own, signal]) : signal,
      });
    };
  }

  private reportGrants(
    row: AccountRow,
    driver: ConnectorDriver,
    states: readonly ConnectorGrantState[],
  ): void {
    const offered = new Set(driver.descriptor.grants.map((grant) => grant.id));
    const known = states.filter(({ id, state }) => offered.has(id) && GRANT_STATES.has(state));
    if (known.length === 0) return;
    this.saveGrants(row, known).catch((error: unknown) =>
      this.deps.logger.warn(undefined, "connector grants not saved", {
        account: row.id,
        ...failureFields(error),
      }),
    );
  }

  private async saveGrants(row: AccountRow, states: readonly ConnectorGrantState[]): Promise<void> {
    const { changed, restored } = await this.deps.database.write(
      (db) => recordGrants(db, row.id, row.credential_revision, states, Date.now()),
      { changed: false, restored: false },
    );
    if (restored)
      await this.deps.onGrantRestored({ connector: row.connector_id, accountId: row.id });
    if (changed) this.deps.onChanged();
  }

  private async recordFailure(row: AccountRow, error: ConnectorError): Promise<void> {
    const { database } = this.deps;
    const { id, credential_revision: revision } = row;
    if (error.code === "signed-out") {
      const expired = await database.write(
        (db) => expireAccount(db, id, revision, Date.now()),
        false,
      );
      if (expired) this.deps.onChanged();
      void this.close(id);
      return;
    }
    const issue = error.toIssue();
    if (!isThrottled(issue) || !issue.retryAt) return;
    const now = Date.now();
    const retryAt = trustedRetryAt({ ...issue, retryAt: issue.retryAt }, now);
    await database.write(
      (db) => holdAccount(db, id, revision, { ...issue, retryAt }, now),
      undefined,
    );
    this.deps.onChanged();
  }
}

async function closeSession(session: ConnectorSession, controller: AbortController): Promise<void> {
  const closing = session.close().catch(() => undefined);
  await Promise.race([closing, delay(CLOSE_GRACE_MS, undefined, { ref: false })]);
  controller.abort(new ConnectorError("interrupted"));
}
