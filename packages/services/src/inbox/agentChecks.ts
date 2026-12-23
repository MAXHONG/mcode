import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { ConnectorError, type ConnectorIssueCode, type InboxIssue } from "@mcode/shared";
import type { ConnectorMessaging, RemoteReply } from "#src/connectors/messages.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { untilAborted } from "./abort.js";
import {
  type CheckTarget,
  noteCheckFailed,
  releaseCheck,
  renewCheck,
  saveAnswer,
} from "./agentStore.js";
import type { ChangeNotifier } from "./changeNotifier.js";
import type { InboxDatabase } from "./database.js";
import { failureFields, issueOf } from "./failure.js";
import type { InboxTimings } from "./timings.js";

/** 发出去之后隔这么多秒各查一次，之后每次隔最后一个。 */
const WAIT_SECONDS = [2, 3, 5, 8];
const MAX_CHECK_SECONDS = 5 * 60;
const REQUEST_SECONDS = 20;

/** 过一会儿可能就好了，接着查；其他错误再查也一样，停下来告诉用户。 */
const TRANSIENT: ReadonlySet<ConnectorIssueCode> = new Set([
  "offline",
  "rate-limited",
  "platform-failed",
  "busy",
  "interrupted",
]);

interface AgentChecksDependencies {
  database: InboxDatabase;
  messaging: Pick<ConnectorMessaging, "agentReplies">;
  notifier: ChangeNotifier;
  logger: ServiceLogger;
  timings: InboxTimings;
}

/**
 * 提问之后把回复读回来。谁在查记在库里，每次查之前都核对，所以在别的窗口里点停止也会停下。
 */
export class AgentChecks {
  readonly holder = randomUUID();
  private readonly closing = new AbortController();
  private readonly running = new Map<string, { abort: AbortController; done: Promise<void> }>();

  constructor(private readonly deps: AgentChecksDependencies) {}

  has(questionId: string): boolean {
    return this.running.has(questionId);
  }

  /** 调用之前要已经用 holder 认领。immediately：用户点了再查一次，不用先等。 */
  start(questionId: string, { immediately }: { immediately: boolean }): void {
    // 刚点了停止又点再查：上一轮还在收尾，放弃它，认领已经是新的一次。
    this.running.get(questionId)?.abort.abort();
    const abort = new AbortController();
    const signal = AbortSignal.any([this.closing.signal, abort.signal]);
    const done = this.follow(questionId, immediately, signal)
      .catch((error: unknown) => {
        if (!signal.aborted) this.logFailure(questionId, error);
      })
      .then(() => (abort.signal.aborted ? undefined : this.release(questionId)))
      .finally(() => {
        if (this.running.get(questionId)?.abort === abort) this.running.delete(questionId);
      });
    this.running.set(questionId, { abort, done });
  }

  /** 正在进行的那次请求也停下。认领由调用方放开。 */
  stop(questionId: string): void {
    this.running.get(questionId)?.abort.abort();
  }

  /** 认领要在关闭数据库之前放开，下次打开时不会还显示“正在查”。 */
  async close(): Promise<void> {
    this.closing.abort(new ConnectorError("interrupted"));
    await Promise.all([...this.running.values()].map(({ done }) => done));
  }

  private async follow(
    questionId: string,
    immediately: boolean,
    signal: AbortSignal,
  ): Promise<void> {
    const { database, notifier } = this.deps;
    const secondMs = this.deps.timings.agentSecondMs;
    const startedAt = performance.now();
    const secondsSince = (at: number) => (performance.now() - at) / secondMs;
    const check = { questionId, holder: this.holder };
    let seen = "";
    let changedAt = startedAt;
    let resumeAt = 0;
    for (let round = 0; ; round += 1) {
      const wait = immediately && round === 0 ? 0 : (WAIT_SECONDS[round] ?? WAIT_SECONDS.at(-1)!);
      await delay(wait * secondMs, undefined, { signal });
      const target = await database.write(
        (db) => renewCheck(db, questionId, this.holder, Date.now()),
        null,
      );
      if (!target) return;
      const last = secondsSince(startedAt) >= MAX_CHECK_SECONDS;
      // 平台要求等的时间没到时不请求，但认领要接着更新。
      if (Date.now() >= resumeAt) {
        const result = await this.read(target, signal);
        if ("issue" in result) {
          const { issue, retry, error } = result;
          if (await database.write((db) => noteCheckFailed(db, check, issue), false)) {
            this.logFailure(questionId, error);
            notifier.changed();
          }
          if (!retry) return;
          resumeAt = issue.connector?.retryAt ?? 0;
        } else {
          const { replies } = result;
          const now = JSON.stringify(replies);
          if (now !== seen) changedAt = performance.now();
          seen = now;
          const progress = {
            replies,
            waited: (Date.now() - target.askedAt) / secondMs,
            quiet: secondsSince(changedAt),
          };
          const { changed, settled } = await database.write(
            (db) => saveAnswer(db, check, progress),
            { changed: false, settled: true },
          );
          if (changed) notifier.changed();
          if (settled) return;
        }
      }
      if (last) return;
    }
  }

  private async read(
    { account, agentId, after, until }: CheckTarget,
    signal: AbortSignal,
  ): Promise<{ replies: RemoteReply[] } | { issue: InboxIssue; retry: boolean; error: unknown }> {
    const timeout = AbortSignal.timeout(REQUEST_SECONDS * this.deps.timings.agentSecondMs);
    const either = AbortSignal.any([signal, timeout]);
    try {
      const found = await untilAborted(
        this.deps.messaging.agentReplies(account, { agentId, after }, either),
        either,
      );
      return {
        replies: found
          .filter(({ sentAt }) => sentAt > after && (until === null || sentAt <= until))
          .toSorted((a, b) => a.sentAt - b.sentAt),
      };
    } catch (error) {
      signal.throwIfAborted();
      // 超时和换登录时被打断，在用户看来都是平台没有回应。
      const failed = !timeout.aborted && error instanceof ConnectorError ? error : null;
      if (!failed || failed.code === "interrupted")
        return {
          issue: { code: "connector", connector: { code: "platform-failed" } },
          retry: timeout.aborted || failed !== null,
          error,
        };
      return { issue: issueOf(failed), retry: TRANSIENT.has(failed.code), error };
    }
  }

  private async release(questionId: string): Promise<void> {
    const { database, notifier } = this.deps;
    try {
      if (await database.write((db) => releaseCheck(db, questionId, this.holder), false))
        notifier.changed();
    } catch (error) {
      this.logFailure(questionId, error);
    }
  }

  private logFailure(questionId: string, error: unknown): void {
    this.deps.logger.warn(undefined, "inbox agent replies not read", {
      question: questionId,
      ...failureFields(error),
    });
  }
}
