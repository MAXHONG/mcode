import { type ConnectorDescriptor, ConnectorError } from "@mcode/shared";
import { type AccountRow, BUDGET_DETAIL } from "./accountStore.js";
import type { ConnectorsDatabase } from "./database.js";
import {
  type DocumentSyncDependencies,
  type DocumentSyncResult,
  syncDocuments,
} from "./documentSync.js";
import { failureFields, toConnectorError } from "./failure.js";
import { type LeaseHold, releaseLease, renewLease } from "./leaseStore.js";
import { nextMonthAt, nextSyncAt, trustedRetryAt } from "./schedule.js";
import { finishSync, interruptSync, setSyncSource, startSync } from "./syncStore.js";
import type { UsageMeter } from "./usageMeter.js";

const DEFAULT_INTERVAL_MINUTES = 60;

export interface AccountWorkerDependencies extends DocumentSyncDependencies {
  database: ConnectorsDatabase;
  usage: UsageMeter;
  minuteMs: number;
  leaseStaleMs: number;
  onChanged(): void;
  /** 一次同步结束，不管结果如何。 */
  onIdle(): void;
}

/** 持有一个账号的租约，负责它的定时同步。租约丢了就作废，由协调者另建。 */
export class AccountWorker {
  private readonly controller = new AbortController();
  private running: Promise<void> | null = null;
  private renewedAt = Date.now();

  constructor(
    private readonly hold: LeaseHold,
    private readonly descriptor: ConnectorDescriptor,
    private readonly deps: AccountWorkerDependencies,
  ) {}

  get lost(): boolean {
    return this.controller.signal.aborted;
  }

  start(account: AccountRow): void {
    if (this.running || this.lost) return;
    this.running = this.sync(account)
      .catch((error: unknown) => {
        if (!this.lost) toConnectorError(error, "sync-account", this.deps.logger);
      })
      .finally(() => {
        this.running = null;
        this.deps.onIdle();
      });
  }

  /** 心跳。睡眠、卡住或写不进库太久时，别的进程可能已经接手，必须当作丢了。 */
  async renew(): Promise<void> {
    if (this.lost) return;
    try {
      if (await this.deps.database.write((db) => renewLease(db, this.hold), false))
        this.renewedAt = Date.now();
      else this.lose();
    } catch (error) {
      this.deps.logger.warn(undefined, "connector lease not renewed", {
        account: this.hold.accountId,
        ...failureFields(error),
      });
      if (Date.now() - this.renewedAt >= this.deps.leaseStaleMs) this.lose();
    }
  }

  /** 停下并交还租约。返回后不再有这个账号的后台请求。 */
  async stop(): Promise<void> {
    this.controller.abort(new ConnectorError("interrupted"));
    await this.running;
    await this.deps.database.write((db) => {
      interruptSync(db, this.hold);
      releaseLease(db, this.hold);
    }, undefined);
  }

  /** 租约已经不归本进程：立即停下，什么都不再写。 */
  lose(): void {
    if (this.lost) return;
    this.deps.logger.info(undefined, "connector lease lost", { account: this.hold.accountId });
    this.controller.abort(new ConnectorError("interrupted"));
  }

  private async confirm(): Promise<void> {
    await this.renew();
    this.controller.signal.throwIfAborted();
  }

  private async sync(account: AccountRow): Promise<void> {
    const { database, usage, onChanged } = this.deps;
    const startedAt = Date.now();
    if (!(await database.write((db) => startSync(db, this.hold, startedAt), false))) return;
    onChanged();
    const requested = account.sync_requested_at !== null;
    // 只是新加了来源、定时还没到：只列新的，不把所有知识库重新列一遍。
    const scheduled = account.next_sync_at === null || account.next_sync_at <= startedAt;
    const request = account.sync_request === "new" && !scheduled ? "new" : "all";
    const usedBefore = await usage.usedThisMonth(account.id);
    const result = await syncDocuments(this.deps, {
      account,
      descriptor: this.descriptor,
      request,
      signal: this.controller.signal,
      confirm: () => this.confirm(),
      assertWithinBudget: () => this.assertWithinBudget(account, requested),
      onSource: async (sourceId) => {
        await database.write((db) => setSyncSource(db, this.hold, sourceId), undefined);
        onChanged();
      },
    });
    await this.confirm();
    await this.record(account, request, usedBefore, result);
    onChanged();
  }

  private async record(
    account: AccountRow,
    request: "all" | "new",
    usedBefore: number,
    result: DocumentSyncResult,
  ): Promise<void> {
    const { database, usage, minuteMs } = this.deps;
    const now = Date.now();
    const issue = result.issue?.toIssue() ?? null;
    if (issue?.retryAt) issue.retryAt = trustedRetryAt(issue.retryAt, now);
    const failures = issue || result.retrySoon ? account.sync_failures + 1 : 0;
    const used = await usage.usedThisMonth(account.id);
    const calls = Math.max(0, used - usedBefore);
    const perSync = request === "all" && !issue ? calls : account.sync_calls;
    const next = nextSyncAt({
      now,
      minuteMs,
      intervalMinutes: this.descriptor.syncIntervalMinutes ?? DEFAULT_INTERVAL_MINUTES,
      issue,
      failures,
      budget:
        account.monthly_budget === null ? null : { limit: account.monthly_budget, used, perSync },
    });
    if (issue && !issue.retryAt) issue.retryAt = Math.round(next);
    const keepSchedule = request === "new" && failures === 0 && account.next_sync_at !== null;
    await database.write(
      (db) =>
        finishSync(
          db,
          this.hold,
          account,
          {
            issue,
            failures,
            completed: request === "all" && !issue ? { calls } : null,
            nextSyncAt: keepSchedule ? account.next_sync_at! : next,
          },
          now,
        ),
      undefined,
    );
  }

  private async assertWithinBudget(account: AccountRow, requested: boolean): Promise<void> {
    const budget = account.monthly_budget;
    if (budget === null || requested) return;
    if ((await this.deps.usage.usedThisMonth(account.id)) < budget) return;
    throw new ConnectorError("quota-exceeded", {
      detail: BUDGET_DETAIL,
      retryAt: nextMonthAt(Date.now()),
    });
  }
}
