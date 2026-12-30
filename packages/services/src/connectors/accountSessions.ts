import { setTimeout as delay } from "node:timers/promises";
import { ConnectorError, type ConnectorGrantState } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { untilAborted } from "./abort.js";
import type { AccountDirectories } from "./accountDirectories.js";
import {
  type AccountRow,
  expireAccount,
  holdAccount,
  isThrottled,
  recordGrants,
  requireSignedIn,
} from "./accountStore.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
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
import type { ConnectorEditing, EditingAccountRef } from "./editing.js";
import { driverLogger, failureFields } from "./failure.js";
import { editingGrant, isChosen, isGranted } from "./grants.js";
import type { ConnectorMessages } from "./messages.js";
import { holdMessages, resumeAuthorizedMessages } from "./messageStore.js";
import { trustedRetryAt } from "./schedule.js";
import type { UsageMeter } from "./usageMeter.js";

/** 驱动收尾（例如结束官方服务的会话）最多等这么久，之后切断它的全部请求。 */
const CLOSE_GRACE_MS = 1_000;
const GRANT_STATES = new Set(["granted", "missing", "pending-review", "expired"]);

interface AccountSessionsDependencies {
  registry: ConnectorRegistry;
  database: ConnectorsDatabase;
  vault: CredentialVault;
  usage: UsageMeter;
  directories: AccountDirectories;
  context: Pick<ConnectorContext, "fetch" | "now" | "appVersion" | "proxyEnvironment">;
  logger: ServiceLogger;
  onChanged(): void;
  /** 使用中发现某项文档授权恢复了，例如管理员刚审核通过。 */
  onDocumentsRestored(account: { connector: string; accountId: string }): Promise<void>;
}

interface OpenSession {
  revision: number;
  /** 插件换了版本、停用后又启用，驱动就不是原来那个了，旧会话不能再用。 */
  driver: ConnectorDriver;
  session: ConnectorSession;
  controller: AbortController;
  /** 正在修改凭证（多半是刷新令牌）的操作。 */
  updates: Set<Promise<unknown>>;
  /** 公司文档助手正在进行的读写有几个。 */
  editing: number;
}

/** 读正文、出计划和核对用 documents，写入看步骤要哪一类。 */
export type EditingFeature = "documents" | "edit" | "comments";

/** 每个账号在本进程只有一个会话，用到时才打开；换过凭证后自动换新的。 */
export class AccountSessions {
  private readonly sessions = new Map<string, OpenSession>();
  private readonly replacements = new Map<string, Promise<void>>();
  /** 登录期间对现有凭证的修改，不属于任何会话。 */
  private readonly signInUpdates = new Set<Promise<unknown>>();

  constructor(private readonly deps: AccountSessionsDependencies) {}

  /** 用账号读文档。驱动的失败原样抛出；其中登录失效、限流会同时记到账号上。 */
  async documents<T>(
    accountId: string,
    run: (documents: ConnectorDocuments, account: AccountRow) => Promise<T>,
  ): Promise<T> {
    const { row, entry, driver } = await this.open(accountId);
    // 只授权了消息的账号，一次文档接口也不调用。
    if (!isChosen(driver.descriptor, row, "documents"))
      throw new ConnectorError("permission-missing");
    if (!entry.session.documents) throw new ConnectorError("invalid-request");
    try {
      return await run(entry.session.documents, row);
    } catch (error) {
      await this.noteFailure(row, error, holdAccount);
      throw error;
    }
  }

  /**
   * 用账号收发消息。登录失效时账号同样过期；限流只推迟收消息，不影响文档同步。
   * 交给 run 的 signal 在会话关闭时也会中止；对方不响应时也立即返回。
   */
  async messages<T>(
    accountId: string,
    feature: "messages" | "send",
    signal: AbortSignal,
    run: (messages: ConnectorMessages, signal: AbortSignal, account: AccountRow) => Promise<T>,
  ): Promise<T> {
    const { row, entry, driver } = await untilAborted(this.open(accountId), signal);
    const { descriptor } = driver;
    if (!isChosen(descriptor, row, "messages")) throw new ConnectorError("permission-missing");
    if (feature === "send" && !isGranted(descriptor, row, "send"))
      throw new ConnectorError("permission-missing");
    if (!entry.session.messages) throw new ConnectorError("invalid-request");
    const either = AbortSignal.any([signal, entry.controller.signal]);
    either.throwIfAborted();
    try {
      return await untilAborted(run(entry.session.messages, either, row), either);
    } catch (error) {
      // 发送太快被拦下，和收消息的限制不是一回事。
      await this.noteFailure(row, error, feature === "messages" ? holdMessages : null);
      throw error;
    }
  }

  /**
   * 用账号读写公司文档助手的文档。登录失效时账号同样过期；限流只影响这一次，不推迟同步。交给 run 的
   * signal 在会话关闭时也会中止；对方不响应时最多再等 graceMs。
   */
  async editing<T>(
    account: EditingAccountRef,
    feature: EditingFeature,
    signal: AbortSignal,
    run: (editing: ConnectorEditing, signal: AbortSignal, account: AccountRow) => Promise<T>,
    graceMs = 0,
  ): Promise<T> {
    const { row, entry, driver } = await untilAborted(this.open(account.accountId), signal);
    assertEditable(driver, row, account, feature);
    if (!entry.session.editing) throw new ConnectorError("document-unsupported");
    const either = AbortSignal.any([signal, entry.controller.signal]);
    either.throwIfAborted();
    entry.editing += 1;
    try {
      return await untilAborted(run(entry.session.editing, either, row), either, graceMs);
    } catch (error) {
      await this.noteFailure(row, error, null);
      const known = error instanceof ConnectorError && error.code === "signed-out";
      // 会话是因为退出登录、移除账号才关的，要说清楚，不能只说被打断了。
      if (!known && this.sessions.get(row.id) !== entry)
        await this.assertEditable(account, feature);
      throw error;
    } finally {
      entry.editing -= 1;
    }
  }

  /** 从库里重读：账号还登录着，这一类授权也还在。别的进程里退出登录，这里要过几秒才会关掉会话。 */
  async assertEditable(account: EditingAccountRef, feature: EditingFeature): Promise<void> {
    const row = await this.deps.database.read((db) => requireSignedIn(db, account.accountId), null);
    if (!row) throw new ConnectorError("not-found");
    const driver = this.deps.registry.drivers.get(row.connector_id);
    if (!driver) throw new ConnectorError("connector-disabled");
    assertEditable(driver, row, account, feature);
  }

  /**
   * 换掉账号的目录和凭证：先关掉正在用旧目录的会话，换好之前要用这个账号的都等着，
   * 否则会用旧凭证在新目录里启动工具。
   */
  async replacing<T>(accountId: string, replace: () => Promise<T>): Promise<T> {
    const replaced = Promise.withResolvers<void>();
    this.replacements.set(accountId, replaced.promise);
    try {
      await this.close(accountId);
      return await replace();
    } finally {
      this.replacements.delete(accountId);
      replaced.resolve();
    }
  }

  /** 重新登录和补授权时，驱动从这里取现有的令牌；过期的在同一把锁里刷新，不会和后台同步抢。 */
  secretsForSignIn(accountId: string): ConnectorSecretStore {
    return this.secretsFor(accountId, this.signInUpdates);
  }

  /** 刚存下新凭证：关掉还拿着旧凭证的会话。已经用新凭证打开的不动，关了会打断刚开始的同步。 */
  async closeBefore(accountId: string, revision: number): Promise<void> {
    const entry = this.sessions.get(accountId);
    if (entry && entry.revision < revision) await this.close(accountId);
  }

  /** 账号已经退出、移除、在别的进程换过凭证，或者连接器换过驱动时，关掉原来打开的会话。 */
  closeOutdated(rows: readonly AccountRow[]): void {
    const current = new Map(rows.map((row) => [row.id, row]));
    for (const [accountId, entry] of this.sessions) {
      const row = current.get(accountId);
      const isCurrent =
        row?.state === "signed-in" &&
        row.credential_revision === entry.revision &&
        this.deps.registry.drivers.get(row.connector_id) === entry.driver;
      if (!isCurrent) void this.close(accountId);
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

  /** 停用的账号照样能处理文档，正在进行的不打断。 */
  async closeUnlessEditing(accountId: string): Promise<void> {
    if (!this.sessions.get(accountId)?.editing) await this.close(accountId);
  }

  async closeAll(): Promise<void> {
    await Promise.all([
      Promise.allSettled(this.signInUpdates),
      ...[...this.sessions.keys()].map((accountId) => this.close(accountId)),
    ]);
  }

  /** 凭证已经从本机删除之后，用取出来的这一份去平台撤销授权。 */
  async revoke(row: AccountRow, secrets: ConnectorSecrets, timeoutMs: number): Promise<void> {
    const driver = this.deps.registry.drivers.get(row.connector_id);
    if (!driver) return;
    const { logger } = this.deps;
    const scope = { connector: row.connector_id, account: row.id };
    const controller = new AbortController();
    let current = secrets;
    const session = driver.open({
      ...this.contextFor(row.id, controller.signal),
      logger: driverLogger(logger, scope),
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

  private async open(
    accountId: string,
  ): Promise<{ row: AccountRow; entry: OpenSession; driver: ConnectorDriver }> {
    while (true) {
      await this.replacements.get(accountId);
      const row = await this.deps.database.read((db) => requireSignedIn(db, accountId), null);
      if (!row) throw new ConnectorError("not-found");
      await this.deps.registry.settled(row.connector_id);
      const driver = this.deps.registry.drivers.get(row.connector_id);
      if (!driver) throw new ConnectorError("connector-disabled");
      // 读库期间可能刚开始换目录。
      if (!this.replacements.has(accountId))
        return { row, driver, entry: this.sessionOf(row, driver) };
    }
  }

  private sessionOf(row: AccountRow, driver: ConnectorDriver): OpenSession {
    const existing = this.sessions.get(row.id);
    if (existing?.revision === row.credential_revision && existing.driver === driver)
      return existing;
    if (existing) void this.close(row.id);
    const controller = new AbortController();
    const updates = new Set<Promise<unknown>>();
    const session = driver.open({
      ...this.contextFor(row.id, controller.signal),
      logger: driverLogger(this.deps.logger, { connector: row.connector_id, account: row.id }),
      secrets: this.secretsFor(row.id, updates),
      reportGrants: (states) => this.reportGrants(row, driver, states),
      countCalls: (calls) => this.deps.usage.count(row.id, calls),
    });
    const entry = {
      revision: row.credential_revision,
      driver,
      session,
      controller,
      updates,
      editing: 0,
    };
    this.sessions.set(row.id, entry);
    return entry;
  }

  private contextFor(accountId: string, signal: AbortSignal) {
    const { context, directories } = this.deps;
    return {
      ...context,
      fetch: this.fetchFor(accountId, signal),
      signal,
      accountId,
      directory: directories.account(accountId),
      toolsDirectory: directories.tools,
    };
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
    this.saveGrants(row, driver, known).catch((error: unknown) =>
      this.deps.logger.warn(undefined, "connector grants not saved", {
        account: row.id,
        ...failureFields(error),
      }),
    );
  }

  private async saveGrants(
    row: AccountRow,
    { descriptor }: ConnectorDriver,
    states: readonly ConnectorGrantState[],
  ): Promise<void> {
    const { changed, documents } = await this.deps.database.write(
      (db) => {
        const change = recordGrants(db, row.id, row.credential_revision, states, Date.now());
        const features = new Set(
          descriptor.grants
            .filter((grant) => change.restored.includes(grant.id))
            .map((grant) => grant.feature),
        );
        if (features.has("messages")) resumeAuthorizedMessages(db, row.id);
        return { changed: change.changed, documents: features.has("documents") };
      },
      { changed: false, documents: false },
    );
    if (documents)
      await this.deps.onDocumentsRestored({ connector: row.connector_id, accountId: row.id });
    if (changed) this.deps.onChanged();
  }

  /** 登录失效记到账号上；平台说了要等多久的用 hold 记下。存不下来不影响原来的错误。 */
  async noteFailure(
    row: AccountRow,
    error: unknown,
    hold: typeof holdAccount | null,
  ): Promise<void> {
    if (!(error instanceof ConnectorError)) return;
    try {
      if (error.code === "signed-out") return await this.expire(row);
      const issue = error.toIssue();
      if (!hold || !isThrottled(issue) || !issue.retryAt) return;
      const now = Date.now();
      const retryAt = trustedRetryAt({ ...issue, retryAt: issue.retryAt }, now);
      await this.deps.database.write(
        (db) => hold(db, row.id, row.credential_revision, { ...issue, retryAt }, now),
        undefined,
      );
      this.deps.onChanged();
    } catch (failure) {
      this.deps.logger.warn(undefined, "connector failure not saved", {
        account: row.id,
        ...failureFields(failure),
      });
    }
  }

  private async expire({ id, credential_revision: revision }: AccountRow): Promise<void> {
    const expired = await this.deps.database.write(
      (db) => expireAccount(db, id, revision, Date.now()),
      false,
    );
    if (expired) this.deps.onChanged();
    void this.close(id);
  }
}

function assertEditable(
  { descriptor }: ConnectorDriver,
  row: AccountRow,
  { connector }: EditingAccountRef,
  feature: EditingFeature,
): void {
  if (row.connector_id !== connector) throw new ConnectorError("not-found");
  if (!descriptor.capabilities.documents?.editing) throw new ConnectorError("document-unsupported");
  // 只授权了消息的账号，一次文档接口也不调用。
  const allowed =
    isChosen(descriptor, row, "documents") &&
    (feature === "documents" || isGranted(descriptor, row, feature));
  if (!allowed)
    throw new ConnectorError("permission-missing", {
      detail: editingGrant(descriptor, row, feature).grants[0],
    });
}

async function closeSession(session: ConnectorSession, controller: AbortController): Promise<void> {
  const closing = session.close().catch(() => undefined);
  await Promise.race([closing, delay(CLOSE_GRACE_MS, undefined, { ref: false })]);
  controller.abort(new ConnectorError("interrupted"));
}
