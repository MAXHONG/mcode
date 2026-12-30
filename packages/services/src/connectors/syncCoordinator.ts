import { randomUUID } from "node:crypto";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { LibraryRemote } from "#src/library/remote.js";
import type { AccountDirectories } from "./accountDirectories.js";
import type { AccountSessions } from "./accountSessions.js";
import {
  type AccountRow,
  getAccount,
  hasEnded,
  hasLeftoverCredential,
  listAccounts,
  markCredentialDeleted,
  resumeConnector,
} from "./accountStore.js";
import { AccountWorker } from "./accountWorker.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import type { CredentialVault } from "./credentialVault.js";
import type { ConnectorsDatabase } from "./database.js";
import { failureFields } from "./failure.js";
import { canReceive, isChosen } from "./grants.js";
import { type LeaseRow, listLeases, liveAccounts, liveHolder } from "./leaseStore.js";
import { libraryAccountState } from "./libraryIssues.js";
import type { InboxLink } from "./inboxLink.js";
import type { MessageSink } from "./messages.js";
import { isSyncDue, syncIntervalMinutes } from "./schedule.js";
import { signOutAccount } from "./signOut.js";
import { takeOverAccount } from "./syncStore.js";
import type { ConnectorsTimings } from "./timings.js";
import type { UsageMeter } from "./usageMeter.js";

interface SyncCoordinatorDependencies {
  registry: ConnectorRegistry;
  database: ConnectorsDatabase;
  library: LibraryRemote;
  sessions: AccountSessions;
  usage: UsageMeter;
  vault: CredentialVault;
  directories: AccountDirectories;
  inbox: InboxLink;
  timings: ConnectorsTimings;
  logger: ServiceLogger;
  onChanged(): void;
}

/** 没删干净的凭证和目录隔几分钟再试；登录中的账号几分钟内不算没人用。 */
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
  /** 刚变过、还没有处理的连接器。 */
  private readonly changedConnectors = new Set<string>();
  private started = false;
  /** 启动的延迟过了，已经看过一次库。 */
  private warmedUp = false;
  private closed = false;
  private pollTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private ticking: Promise<void> | null = null;
  private again = false;
  private seen: string | null = null;
  private failing = false;
  private leftoverAt = 0;

  constructor(private readonly deps: SyncCoordinatorDependencies) {}

  private get leftoverMs(): number {
    return LEFTOVER_MINUTES * this.deps.timings.minuteMs;
  }

  start(): void {
    this.started = true;
    this.deps.database.exists().then(
      (exists) => {
        if (exists) this.begin();
        // 第一次登录做到一半程序就退出了：还没有库，临时目录却可能留着。
        else return this.deps.directories.cleanUp(this.leftoverMs, async () => true);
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

  /**
   * 插件带来的连接器装上、停用、换版本或卸载了。用旧驱动做到一半的立即作废：它们接下来的失败
   * 不能记到账号上。其余的在看库时处理；刚启动时不提前看库，否则内置连接器的启动延迟也跟着没有了。
   */
  connectorsChanged(connectorIds: readonly string[]): void {
    for (const id of connectorIds) this.changedConnectors.add(id);
    for (const [accountId, worker] of this.workers)
      if (connectorIds.includes(worker.descriptor.id))
        this.stopAccount(accountId).catch((error: unknown) =>
          this.deps.logger.warn(undefined, "connector account not stopped", {
            account: accountId,
            ...failureFields(error),
          }),
        );
    if (this.warmedUp) this.wake();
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
      this.warmedUp = true;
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
    const { database, inbox, sessions, timings } = this.deps;
    await this.applyConnectorChanges();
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
    // 排在停下之后：收件箱删除一个账号的内容时，本进程已经不再往里写。
    await inbox.tell(rows, liveAccounts(state.leases, timings.leaseStaleMs));
    await this.deleteLeftovers(rows);
    // 放在最后：资料库暂时写不进去时，不影响上面的停下和交还租约。
    await this.tellLibrary(rows);
  }

  /**
   * 只在刚变过的时候做一次：卸载后又装回来、重新登录的账号，不能被看到得晚的进程再退出一遍。
   * 停用的什么都不删，再启用时马上接着同步。换版本时被打断的请求可能让资料库以为账号用不了，因此能用的
   * 都重新告诉它一次。
   */
  private async applyConnectorChanges(): Promise<void> {
    const { database, registry } = this.deps;
    for (const id of this.changedConnectors) {
      const rows = await database.read(listAccounts, []);
      const own = rows.filter((row) => row.connector_id === id);
      if (registry.drivers.has(id)) {
        await database.write((db) => resumeConnector(db, id), undefined);
        for (const row of own) this.toldLibrary.delete(row.id);
      } else if (registry.isUninstalled(id))
        for (const row of own) if (!hasEnded(row)) await this.signOutUninstalled(row);
      this.changedConnectors.delete(id);
    }
  }

  /** 插件卸载之后没有人能再用这份登录信息。凭证暂时删不掉的，之后由 deleteLeftovers 补上。 */
  private async signOutUninstalled(row: AccountRow): Promise<void> {
    try {
      await signOutAccount({ ...this.deps, coordinator: this }, row);
    } catch (error) {
      this.deps.logger.warn(undefined, "connector account not signed out", {
        account: row.id,
        ...failureFields(error),
      });
    }
  }

  /** 换到了一个没有连接过账号的数据目录。原来的租约在旧库里，过一会儿自己失效。 */
  private async leaveDatabase(): Promise<void> {
    this.stopTimers();
    this.seen = null;
    this.toldLibrary.clear();
    for (const worker of this.workers.values()) worker.lose();
    this.workers.clear();
    await this.deps.sessions.closeAll();
    await this.deps.inbox.tell([], new Set());
    this.deps.onChanged();
  }

  private async tend(row: AccountRow, lease: LeaseRow | undefined): Promise<void> {
    const { database, registry, logger, timings } = this.deps;
    const descriptor = registry.drivers.get(row.connector_id)?.descriptor;
    const wanted = this.wantedFor(row);
    if (!descriptor || (!wanted.documents && !wanted.sink)) return this.stopAccount(row.id);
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
        wake: () => this.wake(),
      });
      this.workers.set(row.id, worker);
    }
    // 接手会改动进度，等锁期间用户也可能停用了它，因此重新读一次再决定。
    const latest = await database.read((db) => getAccount(db, row.id), null);
    if (!latest) return;
    const { documents, sink } = this.wantedFor(latest);
    if (documents && isSyncDue(latest, Date.now(), intervalMs)) worker.beginSync(latest);
    if (sink) await worker.receive(latest, sink);
    else await worker.stopReceiving();
  }

  /** 这个账号现在有哪些后台的事要做。文档和消息分开授权，互不牵连。 */
  private wantedFor(row: AccountRow): { documents: boolean; sink: MessageSink | null } {
    const descriptor = this.deps.registry.drivers.get(row.connector_id)?.descriptor;
    if (!descriptor || row.state !== "signed-in" || row.paused === 1)
      return { documents: false, sink: null };
    const { documents, messages } = descriptor.capabilities;
    return {
      documents: documents !== null && isChosen(descriptor, row, "documents"),
      sink: messages !== null && canReceive(descriptor, row) ? this.deps.inbox.sink : null,
    };
  }

  /** 每个进程都要告诉自己的资料库；没告诉成功的下次再说一遍。 */
  private async tellLibrary(rows: readonly AccountRow[]): Promise<void> {
    const { registry } = this.deps;
    for (const row of rows) {
      if (row.state === "removed" && !this.toldLibrary.has(row.id)) continue;
      const disabled = registry.isDisabled(row.connector_id);
      // 插件还没有读完，说不准能不能用：等知道了再说，免得每次启动都先停一下。
      if (!disabled && !registry.drivers.has(row.connector_id)) continue;
      const { state, retryAt } = libraryAccountState(row, disabled, Date.now());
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
      rows.map((row) => [visiblePart(row), liveHolder(leases.get(row.id), now, leaseStaleMs)]),
    );
    if (this.seen !== null && this.seen !== seen) this.deps.onChanged();
    this.seen = seen;
  }

  /** 退出登录时凭证或目录没删成（文件当时被占用，或程序正好退出）的，之后补上。 */
  private async deleteLeftovers(rows: readonly AccountRow[]): Promise<void> {
    const { database, directories, logger, vault } = this.deps;
    const now = Date.now();
    if (now < this.leftoverAt) return;
    this.leftoverAt = now + this.leftoverMs;
    const before = now - this.leftoverMs;
    const latest = (id: string) => database.read((db) => getAccount(db, id), null);
    for (const { id } of rows.filter((row) => hasLeftoverCredential(row, before))) {
      const row = await latest(id);
      if (!row || !hasLeftoverCredential(row, before)) continue;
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
    await directories.cleanUp(this.leftoverMs, async (accountId) => {
      const row = await latest(accountId);
      return !row || (hasEnded(row) && row.updated_at <= before);
    });
  }
}

/** 有人在看收件箱、收了一次又没有别的变化，不用让界面重新读取；收取时间精确到分钟就够。 */
function visiblePart(row: AccountRow): Partial<AccountRow> {
  const checkedAt = row.messages_checked_at;
  return {
    ...row,
    watched_at: null,
    next_messages_at: null,
    messages_checked_at: checkedAt && Math.floor(checkedAt / 60_000),
  };
}
