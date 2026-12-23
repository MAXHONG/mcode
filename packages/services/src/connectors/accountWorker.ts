import { type ConnectorDescriptor, ConnectorError } from "@mcode/shared";
import { type AccountRow, BUDGET_DETAIL, getAccount } from "./accountStore.js";
import type { ConnectorsDatabase } from "./database.js";
import {
  type DocumentSyncDependencies,
  type DocumentSyncResult,
  syncDocuments,
} from "./documentSync.js";
import { failureFields, toConnectorError } from "./failure.js";
import { type LeaseHold, releaseLease, renewLease } from "./leaseStore.js";
import { MessageReceiver } from "./messageReceiver.js";
import type { MessageSink } from "./messages.js";
import { startMessages, stopMessages } from "./messageStore.js";
import { budgetIssue, nextSyncAt, trustedRetryAt } from "./schedule.js";
import { finishSync, interruptSync, setSyncSource, startSync } from "./syncStore.js";
import type { UsageMeter } from "./usageMeter.js";

export interface AccountWorkerDependencies extends DocumentSyncDependencies {
  database: ConnectorsDatabase;
  usage: UsageMeter;
  minuteMs: number;
  /** 正常的同步间隔。 */
  intervalMs: number;
  leaseStaleMs: number;
  onChanged(): void;
  /** 一次同步或收取结束、收到推送：让协调者马上再看一次库。 */
  wake(): void;
}

/** 持有一个账号的租约，负责它的定时同步和收消息。租约丢了就作废，由协调者另建。 */
export class AccountWorker {
  private readonly controller = new AbortController();
  private running: Promise<void> | null = null;
  private receiver: MessageReceiver | null = null;
  private renewedAt = Date.now();
  /** 同步出错、结果又没能写进库里时，在这之前不再开始，否则会一刻不停地重来。单调时钟，改系统时间不影响。 */
  private restUntil = 0;
  private crashes = 0;

  constructor(
    private readonly hold: LeaseHold,
    private readonly descriptor: ConnectorDescriptor,
    private readonly deps: AccountWorkerDependencies,
  ) {}

  get lost(): boolean {
    return this.controller.signal.aborted;
  }

  /** 该同步文档了。正在同步，或上次的结果没存下来、还在休息时，什么都不做。 */
  beginSync(account: AccountRow): void {
    if (this.running || this.lost || performance.now() < this.restUntil) return;
    this.running = this.sync(account)
      .then(() => {
        this.crashes = 0;
      })
      .catch((error: unknown) => this.recordCrash(account, error))
      .finally(() => {
        this.running = null;
        this.deps.wake();
      });
  }

  /** 协调者每隔几秒来一次；什么时候收由 MessageReceiver 决定。 */
  async receive(account: AccountRow, sink: MessageSink): Promise<void> {
    const capability = this.descriptor.capabilities.messages;
    if (this.lost || !capability) return;
    if (!this.receiver) {
      await this.deps.database.write((db) => startMessages(db, this.hold), undefined);
      this.receiver = new MessageReceiver(this.hold, this.descriptor.id, capability, {
        ...this.deps,
        sink,
        signal: this.controller.signal,
        confirm: () => this.confirm(),
      });
    }
    this.receiver.tend(account);
  }

  /** 消息的授权没有了，或收件箱解除了登记；文档同步照常。 */
  async stopReceiving(): Promise<void> {
    const { receiver } = this;
    if (!receiver) return;
    this.receiver = null;
    await receiver.stop();
    await this.deps.database.write((db) => stopMessages(db, this.hold), undefined);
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
    await Promise.all([this.running, this.receiver?.stop()]);
    await this.deps.database.write((db) => {
      interruptSync(db, this.hold);
      stopMessages(db, this.hold);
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
    // 没开始成：租约已经不在手里，或账号刚停用。前一种要马上认清，否则会反复来试。
    if (!(await database.write((db) => startSync(db, this.hold, startedAt), false)))
      return this.renew();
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
      assertWithinBudget: async () => {
        // 用户点了“立即同步”就照做。
        if (!requested) await usage.assertWithinBudget(account.id);
      },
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
    const { database, usage, minuteMs, intervalMs } = this.deps;
    const now = Date.now();
    const used = await usage.usedThisMonth(account.id);
    const calls = Math.max(0, used - usedBefore);
    await database.write((db) => {
      // 同步要好几分钟，期间用户可能改了上限：按现在的算，和修改在同一个库里前后排开。
      const limit = getAccount(db, account.id)?.monthly_budget ?? null;
      const raised =
        result.issue?.detail === BUDGET_DETAIL &&
        !budgetIssue({ monthly_budget: limit }, used, now);
      const issue = raised ? null : (result.issue?.toIssue() ?? null);
      if (issue?.retryAt !== undefined)
        issue.retryAt = trustedRetryAt({ ...issue, retryAt: issue.retryAt }, now);
      const failures = issue || result.retrySoon ? account.sync_failures + 1 : 0;
      const completed = request === "all" && !issue && !raised;
      const perSync = completed ? calls : account.sync_calls;
      const next = nextSyncAt({
        now,
        minuteMs,
        intervalMs,
        issue,
        failures,
        budget: limit === null ? null : { limit, used, perSync },
      });
      if (issue && !issue.retryAt) issue.retryAt = Math.round(next);
      const keepSchedule = request === "new" && failures === 0 && account.next_sync_at !== null;
      const outcome = { issue, failures, completed: completed ? { calls } : null };
      // 列到一半因为原来的上限停下的，马上接着列完。
      const at = raised ? now : keepSchedule ? account.next_sync_at! : next;
      finishSync(db, this.hold, account, { ...outcome, nextSyncAt: at }, now);
    }, undefined);
  }

  /** 列目录之外出了意外，例如资料库读不了。记到账号上，隔一会儿再试。 */
  private async recordCrash(account: AccountRow, error: unknown): Promise<void> {
    if (this.lost) return;
    const { database, logger, minuteMs, intervalMs } = this.deps;
    const failure = toConnectorError(error, "sync-account", logger);
    const now = Date.now();
    this.crashes += 1;
    const failures = Math.max(this.crashes, account.sync_failures + 1);
    const next = nextSyncAt({ now, minuteMs, intervalMs, issue: null, failures, budget: null });
    const issue = { ...failure.toIssue(), retryAt: Math.round(next) };
    try {
      await database.write(
        (db) =>
          finishSync(
            db,
            this.hold,
            account,
            { issue, failures, completed: null, nextSyncAt: next },
            now,
          ),
        undefined,
      );
    } catch (writeError) {
      this.restUntil = performance.now() + (next - now);
      logger.warn(undefined, "connector sync result not saved", {
        account: account.id,
        ...failureFields(writeError),
      });
    }
  }
}
