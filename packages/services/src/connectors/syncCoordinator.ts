import { randomUUID } from "node:crypto";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { LibraryRemote } from "#src/library/remote.js";
import type { AccountSessions } from "./accountSessions.js";
import {
  type AccountRow,
  getAccount,
  hasLeftoverCredential,
  listAccounts,
  markCredentialDeleted,
} from "./accountStore.js";
import { AccountWorker } from "./accountWorker.js";
import type { CredentialVault } from "./credentialVault.js";
import type { ConnectorsDatabase } from "./database.js";
import type { ConnectorDriver } from "./driver.js";
import { failureFields } from "./failure.js";
import { type LeaseRow, listLeases, liveHolder } from "./leaseStore.js";
import { libraryAccountState } from "./libraryIssues.js";
import { isSyncDue, syncIntervalMinutes } from "./schedule.js";
import { takeOverAccount } from "./syncStore.js";
import type { ConnectorsTimings } from "./timings.js";
import type { UsageMeter } from "./usageMeter.js";

interface SyncCoordinatorDependencies {
  drivers: ReadonlyMap<string, ConnectorDriver>;
  database: ConnectorsDatabase;
  library: LibraryRemote;
  sessions: AccountSessions;
  usage: UsageMeter;
  vault: CredentialVault;
  timings: ConnectorsTimings;
  logger: ServiceLogger;
  onChanged(): void;
}

/** 没删干净的凭证隔几分钟再试；登录中的账号几分钟内不算没人用。 */
const LEFTOVER_MINUTES = 5;

/**
 * 定时看一次库，决定本进程负责哪些账号。用户的操作和别的进程的请求都写在库里，这里不接收
 * 命令，因此哪个进程负责同步都一样。没有库（从来没有连接过账号）时不起任何定时器。
 */
export class SyncCoordinator {
  /** 本进程的身份。不用进程号：它会被重用，容器之间也互相看不见。 */
  readonly holder = randomUUID();
  private readonly workers = new Map<string, AccountWorker>();
  private readonly toldLibrary = new Map<string, string>();
  private started = false;
  private closed = false;
  private pollTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;
  private again = false;
  private seen: string | null = null;
  private failing = false;
  private leftoverAt = 0;

  constructor(private readonly deps: SyncCoordinatorDependencies) {}

  start(): void {
    this.started = true;
    this.deps.database.exists().then(
      (exists) => {
        if (exists) this.begin();
      },
      (error: unknown) =>
        this.deps.logger.warn(undefined, "connectors not started", failureFields(error)),
    );
  }

  /** 库打开了：启动时已有，或刚完成第一次登录。 */
  begin(): void {
    if (!this.started || this.closed || this.pollTimer) return;
    const { startDelayMs, heartbeatMs } = this.deps.timings;
    this.pollAfter(startDelayMs * (1 + Math.random() * 1.5));
    this.heartbeatTimer = setInterval(() => {
      for (const worker of this.workers.values()) void worker.renew();
    }, heartbeatMs);
    this.heartbeatTimer.unref();
  }

  /** 库里有变化，马上看一次。启动的延迟还没过时也不再等：用户已经在操作了。 */
  wake(): void {
    if (!this.pollTimer || this.closed) return;
    if (this.ticking) {
      this.again = true;
      return;
    }
    this.pollAfter(0);
  }

  /** 停下本进程对这个账号的后台请求。别的进程在下一次看库时停下。 */
  async stopAccount(accountId: string): Promise<void> {
    const worker = this.workers.get(accountId);
    this.workers.delete(accountId);
    await worker?.stop();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.stopTimers();
    await Promise.allSettled([...this.workers.keys()].map((id) => this.stopAccount(id)));
    await this.ticking;
    // 收尾时可能正好接手了一个账号。
    await Promise.allSettled([...this.workers.keys()].map((id) => this.stopAccount(id)));
  }

  private pollAfter(ms: number): void {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => {
      this.ticking = this.tick()
        .then(
          () => {
            this.failing = false;
          },
          (error: unknown) => {
            // 每隔几秒就会再试，同一个问题只记一次。
            if (!this.failing && !this.closed)
              this.deps.logger.warn(undefined, "connectors check failed", failureFields(error));
            this.failing = true;
          },
        )
        .finally(() => {
          this.ticking = null;
          if (this.closed || !this.pollTimer) return;
          this.pollAfter(this.again ? 0 : this.deps.timings.pollMs);
          this.again = false;
        });
    }, ms);
    this.pollTimer.unref();
  }

  private stopTimers(): void {
    if (this.pollTimer) clearTimeout(this.pollTimer);
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.pollTimer = null;
    this.heartbeatTimer = null;
  }

  private async tick(): Promise<void> {
    const { database, sessions } = this.deps;
    const state = await database.read(
      (db) => ({ rows: listAccounts(db), leases: listLeases(db) }),
      null,
    );
    if (!state) return this.leaveDatabase();
    const { rows } = state;
    const leases = new Map(state.leases.map((lease) => [lease.account_id, lease]));
    sessions.closeOutdated(rows);
    this.announceChanges(rows, leases);
    for (const row of rows) await this.tend(row, leases.get(row.id));
    const known = new Set(rows.map((row) => row.id));
    for (const id of this.workers.keys()) if (!known.has(id)) await this.stopAccount(id);
    await this.deleteLeftovers(rows);
    // 放在最后：资料库暂时写不进去时，不影响上面的停下和交还租约。
    await this.tellLibrary(rows);
  }

  /** 换到了一个没有连接过账号的数据目录。原来的租约在旧库里，过一会儿自己失效。 */
  private async leaveDatabase(): Promise<void> {
    this.stopTimers();
    this.seen = null;
    this.toldLibrary.clear();
    for (const worker of this.workers.values()) worker.lose();
    this.workers.clear();
    await this.deps.sessions.closeAll();
    this.deps.onChanged();
  }

  private async tend(row: AccountRow, lease: LeaseRow | undefined): Promise<void> {
    const { database, drivers, logger, timings } = this.deps;
    const descriptor = drivers.get(row.connector_id)?.descriptor;
    const wanted =
      row.state === "signed-in" && row.paused === 0 && descriptor?.capabilities.documents != null;
    if (!wanted) return this.stopAccount(row.id);
    const intervalMs = syncIntervalMinutes(descriptor) * timings.minuteMs;
    let worker = this.workers.get(row.id);
    if (worker?.lost) {
      this.workers.delete(row.id);
      worker = undefined;
    }
    if (!worker) {
      const holder = liveHolder(lease, Date.now(), timings.leaseStaleMs);
      if (this.closed || (holder && holder !== this.holder)) return;
      const hold = await database.write(
        (db) => takeOverAccount(db, row.id, this.holder, timings.leaseStaleMs),
        null,
      );
      if (!hold) return;
      logger.info(undefined, "connector lease acquired", {
        connector: row.connector_id,
        account: row.id,
      });
      worker = new AccountWorker(hold, descriptor, {
        ...this.deps,
        minuteMs: timings.minuteMs,
        intervalMs,
        leaseStaleMs: timings.leaseStaleMs,
        onIdle: () => this.wake(),
      });
      this.workers.set(row.id, worker);
    }
    // 接手会改动进度，等锁期间用户也可能停用了它，因此重新读一次再决定。
    const latest = await database.read((db) => getAccount(db, row.id), null);
    if (latest && isSyncDue(latest, Date.now(), intervalMs)) worker.start(latest);
  }

  /** 每个进程都要告诉自己的资料库；没告诉成功的下次再说一遍。 */
  private async tellLibrary(rows: readonly AccountRow[]): Promise<void> {
    for (const row of rows) {
      if (row.state === "removed" && !this.toldLibrary.has(row.id)) continue;
      const { state, retryAt } = libraryAccountState(row, Date.now());
      // 上限变了也说一遍：资料库据此马上接着自动整理，不用等到下个月。
      const told = `${state} ${retryAt ?? ""} ${row.monthly_budget ?? ""}`;
      if (this.toldLibrary.get(row.id) === told) continue;
      const account = { connector: row.connector_id, accountId: row.id };
      await this.deps.library.setAccountState(account, state, retryAt);
      this.toldLibrary.set(row.id, told);
    }
  }

  /** 别的进程的操作在这里反映到本进程的界面。 */
  private announceChanges(
    rows: readonly AccountRow[],
    leases: ReadonlyMap<string, LeaseRow>,
  ): void {
    const now = Date.now();
    const { leaseStaleMs } = this.deps.timings;
    const seen = JSON.stringify(
      rows.map((row) => [row, liveHolder(leases.get(row.id), now, leaseStaleMs)]),
    );
    if (this.seen !== null && this.seen !== seen) this.deps.onChanged();
    this.seen = seen;
  }

  /** 退出登录时凭证没删成（凭据文件当时坏了，或程序正好退出）的，之后补上。 */
  private async deleteLeftovers(rows: readonly AccountRow[]): Promise<void> {
    const { database, logger, timings, vault } = this.deps;
    const now = Date.now();
    if (now < this.leftoverAt) return;
    const before = now - LEFTOVER_MINUTES * timings.minuteMs;
    const leftovers = rows.filter((row) => hasLeftoverCredential(row, before));
    if (leftovers.length === 0) return;
    this.leftoverAt = now + LEFTOVER_MINUTES * timings.minuteMs;
    for (const { id } of leftovers) {
      const latest = await database.read((db) => getAccount(db, id), null);
      if (!latest || !hasLeftoverCredential(latest, before)) continue;
      try {
        await vault.take(id);
        await database.write((db) => markCredentialDeleted(db, id), undefined);
      } catch (error) {
        logger.warn(undefined, "connector credential not deleted", {
          account: id,
          ...failureFields(error),
        });
      }
    }
  }
}
