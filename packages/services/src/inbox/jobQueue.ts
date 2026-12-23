import { InboxError, type InboxIssue, type InboxIssueCode } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { ChangeNotifier } from "./changeNotifier.js";
import type { DailyDigests } from "./dailyDigests.js";
import type { InboxDatabase, InboxDb } from "./database.js";
import { failureFields, issueOf, toPublicError } from "./failure.js";
import {
  claimJob,
  deleteJob,
  finishClaim,
  holdsClaim,
  type JobClaim,
  keepClaim,
  listDueJobs,
  moveJob,
  nextJobAt,
  returnClaim,
} from "./jobClaims.js";
import type { JobKind } from "./jobStore.js";
import { type ModelClient, TRANSIENT_ISSUES } from "./modelClient.js";
import { dailyLimitReached, localTime } from "./modelRequests.js";
import { readSettings } from "./settingsStore.js";

const HEARTBEAT_MS = 5_000;
const MIN_WAIT_MS = 1_000;
/** 别的进程排的队这里收不到通知，隔一阵自己看一次。 */
const MAX_WAIT_MS = 15 * 60_000;
/** 同一件事失败之后隔多久再试；次数更多时用最后一个。 */
const RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000, 2 * 60 * 60_000] as const;
/** 接连失败时多半是网络或服务有问题，整个队列歇一会儿，不把每件事的重试次数都用完。 */
const COOL_DOWN_MS = 60_000;
const MAX_COOL_DOWN_MS = 15 * 60_000;
/** 模型用不了（没登录、被停用）时隔这么久再看一次；用户改了设置会马上重试。 */
const BLOCKED_RETRY_MS = 10 * 60_000;

/** 和内容无关、换一条也一样的问题。 */
const BLOCKING_ISSUES: ReadonlySet<InboxIssueCode> = new Set([
  "model-not-selected",
  "model-unavailable",
  "model-auth",
  "daily-limit",
]);

export interface JobFailure {
  issue: InboxIssue;
  /** 加上这一次，一共失败了几次。 */
  attempts: number;
  /** 模型用不了或当天次数用完，和这件事本身无关。 */
  blocked: boolean;
}

/** 写回结果，和结束任务在同一个事务里；期间重新排了队就不会调用。 */
export type JobResult = (db: InboxDb, now: number) => void;

export interface JobHandler {
  /** 做完返回怎样写回；已经不用做了返回 null。取消时尽快抛错。 */
  run(targetId: string, signal: AbortSignal): Promise<JobResult | null>;
  /** 记下为什么没做成。返回 true 表示任务留着，过一会儿再试。 */
  failed(db: InboxDb, targetId: string, failure: JobFailure, now: number): boolean;
}

interface JobQueueDependencies {
  database: InboxDatabase;
  model: ModelClient;
  handlers: Readonly<Record<JobKind, JobHandler>>;
  dailyDigests: DailyDigests;
  notifier: ChangeNotifier;
  logger: ServiceLogger;
}

interface RunningJob {
  claim: JobClaim;
  controller: AbortController;
  done: Promise<void>;
}

/**
 * 整理、起草和摘要的队列。要做什么都在库里，几个进程一起认领；这里只管唤醒、心跳、重试和停下。
 */
export class JobQueue {
  private readonly running = new Set<RunningJob>();
  private filling: Promise<void> | null = null;
  private again = false;
  private timer: NodeJS.Timeout | null = null;
  private coolUntil = 0;
  private failureStreak = 0;
  private closed = false;

  constructor(private readonly deps: JobQueueDependencies) {}

  /** 库里可能有了新任务，或取消了正在做的。可以随便调用。 */
  wake(): void {
    if (this.closed) return;
    if (this.filling) {
      this.again = true;
      return;
    }
    this.filling = this.fill()
      .catch((error: unknown) => {
        this.deps.logger.error(undefined, "inbox queue failed", failureFields(error));
        this.wakeAt(Date.now() + COOL_DOWN_MS);
      })
      .finally(() => {
        this.filling = null;
        if (!this.again) return;
        this.again = false;
        this.wake();
      });
  }

  /** 停下正在做的，把它们交还给别的进程。 */
  async close(): Promise<void> {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    for (const job of this.running) job.controller.abort(new InboxError("internal"));
    await this.filling;
    await Promise.all([...this.running].map((job) => job.done));
  }

  private async fill(): Promise<void> {
    const { database, dailyDigests, notifier } = this.deps;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    await this.stopCancelled();
    const hasModel = await database.read((db) => readSettings(db).model !== null, false);
    // 没有库或没有指定模型时什么都不做，也不留定时器；指定模型时会再唤醒。
    if (!hasModel || this.closed) return;
    const digests = await dailyDigests.schedule(Date.now());
    if (digests.created) notifier.changed();
    await this.startDue();
    const jobAt = await database.read((db) => nextJobAt(db, Date.now()), null);
    const times = [
      jobAt === null ? null : Math.max(jobAt, this.coolUntil),
      digests.nextAt,
      Date.now() + MAX_WAIT_MS,
    ];
    this.wakeAt(Math.min(...times.filter((at) => at !== null)));
  }

  private async startDue(): Promise<void> {
    const { database } = this.deps;
    const hasDue = () => database.read((db) => listDueJobs(db, Date.now()).length > 0, false);
    if (!(await hasDue())) return;
    const issue = await this.findBlock();
    if (issue) return this.postponeDue(issue);
    while (!this.closed) {
      const now = Date.now();
      const claim = await database.write((db) => claimJob(db, now, now < this.coolUntil), null);
      if (!claim) return;
      this.start(claim);
    }
  }

  /** 认领之前先看模型能不能用、今天还有没有次数，免得白读一遍内容、白查一次资料。 */
  private async findBlock(): Promise<InboxIssue | null> {
    const { database, model, logger } = this.deps;
    if (await database.read((db) => dailyLimitReached(db, Date.now()), false))
      return { code: "daily-limit" };
    try {
      await model.describe("triage");
      return null;
    } catch (error) {
      return issueOf(toPublicError(error, "check-model", logger));
    }
  }

  /** 到了时间的全部推迟，各自写明原因。 */
  private async postponeDue(issue: InboxIssue): Promise<void> {
    const { database, handlers, logger, notifier } = this.deps;
    const failure = { issue, attempts: 0, blocked: true };
    const count = await database.write((db) => {
      const now = Date.now();
      const until = issue.code === "daily-limit" ? localTime(now, 1, 0) : now + BLOCKED_RETRY_MS;
      const due = listDueJobs(db, now);
      for (const job of due) {
        if (handlers[job.kind].failed(db, job.targetId, failure, now)) moveJob(db, job.id, until);
        else deleteJob(db, job.id);
      }
      return due.length;
    }, 0);
    if (count === 0) return;
    logger.warn(undefined, "inbox jobs postponed", { code: issue.code, count });
    notifier.changed();
  }

  private start(claim: JobClaim): void {
    const controller = new AbortController();
    const job: RunningJob = { claim, controller, done: Promise.resolve() };
    // 认领的同时可能已经开始关闭。
    if (this.closed) controller.abort(new InboxError("internal"));
    this.running.add(job);
    job.done = this.runJob(claim, controller)
      .catch((error: unknown) => {
        // 连失败都没能写进库：认领到期后会重做。
        this.deps.logger.error(undefined, "inbox job not recorded", {
          kind: claim.kind,
          target: claim.targetId,
          ...failureFields(error),
        });
      })
      .finally(() => {
        this.running.delete(job);
        this.wake();
      });
  }

  private async runJob(claim: JobClaim, controller: AbortController): Promise<void> {
    const { database, handlers, logger, notifier } = this.deps;
    const { kind, targetId } = claim;
    const startedAt = Date.now();
    const heartbeat = setInterval(() => {
      database
        .write((db) => keepClaim(db, claim, Date.now()), false)
        .then((held) => {
          if (!held) controller.abort(new InboxError("conflict"));
        })
        // 写不进心跳时接着做：写回结果时还会再核对一次认领。
        .catch(() => undefined);
    }, HEARTBEAT_MS);
    heartbeat.unref();
    try {
      controller.signal.throwIfAborted();
      const result = await handlers[kind].run(targetId, controller.signal);
      const saved = await database.write((db) => {
        if (!finishClaim(db, claim)) return false;
        result?.(db, Date.now());
        return true;
      }, false);
      if (result) this.resetCoolDown();
      logger.info(undefined, saved ? "inbox job finished" : "inbox job discarded", {
        kind,
        target: targetId,
        durationMs: Date.now() - startedAt,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        await database.write((db) => returnClaim(db, claim), undefined);
        return;
      }
      await this.recordFailure(claim, issueOf(toPublicError(error, kind, logger)));
    } finally {
      clearInterval(heartbeat);
      notifier.changed();
    }
  }

  private async recordFailure(claim: JobClaim, issue: InboxIssue): Promise<void> {
    const { database, handlers, logger } = this.deps;
    const { kind, targetId } = claim;
    logger.warn(undefined, "inbox job failed", { kind, target: targetId, code: issue.code });
    if (BLOCKING_ISSUES.has(issue.code)) {
      const held = await database.write((db) => {
        const valid = holdsClaim(db, claim);
        returnClaim(db, claim);
        return valid;
      }, false);
      // 认领已经失效的，多半是用户刚换了模型，不说明新的也用不了。
      if (held) await this.postponeDue(issue);
      return;
    }
    const attempts = claim.attempts + 1;
    const held = await database.write((db) => {
      if (!holdsClaim(db, claim)) return false;
      const now = Date.now();
      const delay = RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length) - 1]!;
      if (handlers[kind].failed(db, targetId, { issue, attempts, blocked: false }, now))
        returnClaim(db, claim, { runAt: now + delay, attempts });
      else finishClaim(db, claim);
      return true;
    }, false);
    if (held && TRANSIENT_ISSUES.has(issue.code)) this.coolDown(issue.code);
  }

  private coolDown(code: InboxIssueCode): void {
    this.failureStreak += 1;
    if (this.failureStreak < 2 && code !== "model-rate-limited") return;
    const wait = Math.min(COOL_DOWN_MS * 2 ** (this.failureStreak - 1), MAX_COOL_DOWN_MS);
    this.coolUntil = Date.now() + wait;
  }

  private resetCoolDown(): void {
    this.failureStreak = 0;
    this.coolUntil = 0;
  }

  /** 重新排了队、被取消的，不等模型答完就停下。 */
  private async stopCancelled(): Promise<void> {
    if (this.running.size === 0) return;
    const jobs = [...this.running];
    const lost = await this.deps.database.read(
      (db) => jobs.filter((job) => !holdsClaim(db, job.claim)),
      jobs,
    );
    for (const job of lost) job.controller.abort(new InboxError("conflict"));
  }

  private wakeAt(at: number): void {
    if (this.closed) return;
    if (this.timer) clearTimeout(this.timer);
    const wait = Math.min(MAX_WAIT_MS, Math.max(MIN_WAIT_MS, at - Date.now()));
    this.timer = setTimeout(() => this.wake(), wait);
    this.timer.unref();
  }
}
