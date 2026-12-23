import { type ConnectorCapabilities, ConnectorError } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { eachUntilAborted } from "./abort.js";
import type { AccountSessions } from "./accountSessions.js";
import {
  type AccountRow,
  BUDGET_DETAIL,
  currentMessagesIssue,
  getAccount,
  readMessagesIssue,
} from "./accountStore.js";
import { ConversationListing } from "./conversationListing.js";
import type { ConnectorsDatabase } from "./database.js";
import { failureFields, toConnectorError } from "./failure.js";
import type { LeaseHold } from "./leaseStore.js";
import { unreadRanges } from "./messageRanges.js";
import {
  type ConnectorMessages,
  INCOMPLETE_SEARCH_DETAIL,
  type MessageRange,
  type MessageSink,
} from "./messages.js";
import { finishMessages } from "./messageStore.js";
import { MessageWatch } from "./messageWatch.js";
import {
  budgetIssue,
  LONGEST_WAIT_MS,
  nextMessagesAt,
  rateLimitedUntil,
  trustedRetryAt,
} from "./schedule.js";
import type { UsageMeter } from "./usageMeter.js";

/** 收件箱最后一次读取之后，这么久内都算有人在看。 */
const WATCHED_MINUTES = 3;
/** 有推送时也隔一会儿补拉一次：推送可能悄悄断掉或漏掉。 */
const PUSH_FALLBACK_MINUTES = 10;
/** 推送说有新消息却没有读到：平台过一会儿才查得到，隔 20 秒再读一次。 */
const EMPTY_PULL_MINUTES = 1 / 3;
/** 失败后最多等半个多小时；比这个再加两个平时的间隔还久，说明系统时间被往回调过。 */
const LONGEST_BACKOFF_MINUTES = 45;

export interface MessageReceiverDependencies {
  database: ConnectorsDatabase;
  sessions: AccountSessions;
  usage: UsageMeter;
  sink: MessageSink;
  logger: ServiceLogger;
  minuteMs: number;
  /** 负责这个账号的整段时间；租约丢了或停下时中止。 */
  signal: AbortSignal;
  /** 核对租约；失效时抛错。每次写收件箱之前都要调用。 */
  confirm(): Promise<void>;
  /** 让协调者马上再看一次库，由它回头调用 tend。 */
  wake(): void;
}

/**
 * 持有租约的进程替一个账号收消息：定时、收到推送、用户打开收件箱时，从收件箱记下的时间读到
 * 现在。和文档同步共用租约，进度、错误和等待时间各是各的。
 */
export class MessageReceiver {
  private readonly controller = new AbortController();
  private readonly signal: AbortSignal;
  private readonly conversations: ConversationListing;
  private readonly watch: MessageWatch | null;
  private running: Promise<void> | null = null;
  /** 用户刚打开收件箱：不等定时，失败后的等待也跳过。 */
  private opened = false;
  /** 推送说有新消息、刚接通或刚断开：不等定时。 */
  private pulled = false;
  private watched = false;
  private live = false;
  /** 结果没能存下来的时间，隔一会儿再试。 */
  private unsavedAt = 0;

  constructor(
    private readonly hold: LeaseHold,
    private readonly connector: string,
    private readonly capability: NonNullable<ConnectorCapabilities["messages"]>,
    private readonly deps: MessageReceiverDependencies,
  ) {
    this.signal = AbortSignal.any([deps.signal, this.controller.signal]);
    this.conversations = new ConversationListing(deps.minuteMs);
    this.watch = capability.receive === "push" ? this.createWatch() : null;
  }

  /** 协调者每隔几秒带着最新的一行来一次；该收的时候就在后台收。 */
  tend(account: AccountRow): void {
    if (this.signal.aborted) return;
    const now = Date.now();
    this.noticeWatching(account, now);
    // 到了用户设的每月上限：推送也停下，否则每条新消息都会引来一次请求。
    if (readMessagesIssue(account)?.detail === BUDGET_DETAIL) this.watch?.stop();
    else this.watch?.start();
    const live = this.watch?.live ?? false;
    if (this.live && !live) this.pulled = true;
    this.live = live;
    if (this.running || !this.isDue(account, now)) return;
    const { pulled } = this;
    this.opened = false;
    this.pulled = false;
    this.running = this.receive(account, pulled)
      .catch((error: unknown) => {
        if (this.signal.aborted) return;
        toConnectorError(error, "receive-messages", this.deps.logger);
        this.unsavedAt = Date.now();
      })
      .finally(() => {
        this.running = null;
        this.deps.wake();
      });
  }

  /** 返回后不再请求，也不再写收件箱。 */
  async stop(): Promise<void> {
    this.controller.abort();
    this.watch?.stop();
    await this.running;
  }

  private createWatch(): MessageWatch {
    const { sessions, logger, minuteMs, wake } = this.deps;
    const { accountId } = this.hold;
    return new MessageWatch({
      minuteMs,
      subscribe: (handlers, stopped) =>
        sessions.messages(
          accountId,
          "messages",
          AbortSignal.any([this.signal, stopped]),
          async (messages, signal) => messages.watch?.(handlers, signal),
        ),
      onPull: () => {
        this.pulled = true;
        wake();
      },
      onEnded: (error, failures) => {
        if (failures === 1 && !this.signal.aborted)
          logger.warn(undefined, "connector message push ended", {
            connector: this.connector,
            account: accountId,
            ...failureFields(error),
          });
      },
    });
  }

  private noticeWatching(account: AccountRow, now: number): void {
    const { watched_at: seenAt } = account;
    const watched =
      seenAt !== null && Math.abs(now - seenAt) < WATCHED_MINUTES * this.deps.minuteMs;
    if (watched && !this.watched) this.opened = true;
    this.watched = watched;
  }

  private isDue(account: AccountRow, now: number): boolean {
    if (Math.abs(now - this.unsavedAt) < this.deps.minuteMs) return false;
    const issue = currentMessagesIssue(account, now);
    if (rateLimitedUntil(issue, now) !== null) return false;
    // 额度用完时打开收件箱就试一次：可能刚加了额度，用户自己设的上限也只管定时收取。
    if (this.opened) return true;
    const wait = (account.next_messages_at ?? now) - now;
    const { idle } = this.capability.pollSeconds;
    const usual = (LONGEST_BACKOFF_MINUTES + idle / 30) * this.deps.minuteMs;
    if (wait <= 0 || wait > (issue?.code === "quota-exceeded" ? LONGEST_WAIT_MS : usual))
      return true;
    // 失败后的等待只有断网时可以跳过：推送又通了，说明网络恢复了。
    return this.pulled && (account.messages_failures === 0 || issue?.code === "offline");
  }

  private async receive(account: AccountRow, pulled: boolean): Promise<void> {
    const startedAt = Date.now();
    let result = { received: 0, fresh: false };
    let failure: ConnectorError | null = null;
    try {
      result = await this.readNew(account, startedAt);
    } catch (error) {
      this.signal.throwIfAborted();
      failure = toConnectorError(error, "receive-messages", this.deps.logger);
      // 会话因为换了凭证被关掉：不算失败，用新的重来。
      if (failure.code === "interrupted") return;
    }
    this.log(account, startedAt, result.received, failure);
    await this.record(account, startedAt, failure, pulled && !result.fresh);
  }

  /** fresh 表示读到了比以前都新的消息，不只是重叠的那一段里的。 */
  private async readNew(
    account: AccountRow,
    now: number,
  ): Promise<{ received: number; fresh: boolean }> {
    const { sessions, sink, confirm } = this.deps;
    const ref = { connector: this.connector, accountId: account.id };
    await confirm();
    await this.assertWithinBudget();
    const progress = await sink.progress(ref);
    const { ranges, skippedFrom } = unreadRanges(progress, now);
    const result = { received: 0, fresh: false };
    await sessions.messages(account.id, "messages", this.signal, async (messages, signal) => {
      const listWhenDue = async () => {
        if (!this.conversations.due) return;
        const batches = eachUntilAborted(messages.listConversations(signal), signal);
        await this.conversations.list(batches, async (batch) => {
          await confirm();
          await sink.saveConversations(ref, batch);
        });
      };
      await listWhenDue();
      // 有一段没有找全：后面的照常读，否则新消息跟着收不到；进度停在这一段之前。
      let incomplete: ConnectorError | undefined;
      for (const [index, range] of ranges.entries()) {
        const read = await this.readRange(account, messages, range, signal);
        const { received, latest } = read;
        incomplete ??= read.incomplete;
        if (incomplete) continue;
        await confirm();
        const complete = { from: range.from, to: Math.min(range.to, now) };
        await sink.completeRange(ref, complete, index === 0 ? skippedFrom : null, latest);
        result.received += received;
        if (latest !== undefined && latest > (progress?.lastMessageAt ?? 0)) result.fresh = true;
      }
      await listWhenDue();
      if (incomplete) throw incomplete;
    });
    return result;
  }

  private async readRange(
    account: AccountRow,
    messages: ConnectorMessages,
    range: MessageRange,
    signal: AbortSignal,
  ): Promise<{ received: number; latest?: number; incomplete?: ConnectorError }> {
    const { sink, confirm } = this.deps;
    let received = 0;
    let latest: number | undefined;
    try {
      for await (const batch of eachUntilAborted(messages.poll(range, signal), signal)) {
        await confirm();
        await sink.saveMessages({ connector: this.connector, accountId: account.id }, batch);
        this.conversations.see(batch);
        received += batch.messages.length;
        for (const { sentAt } of batch.messages)
          if (sentAt < range.to) latest = Math.max(latest ?? sentAt, sentAt);
        await this.assertWithinBudget();
      }
    } catch (error) {
      if (!(error instanceof ConnectorError) || error.detail !== INCOMPLETE_SEARCH_DETAIL)
        throw error;
      return { received, incomplete: error };
    }
    return { received, latest };
  }

  private async assertWithinBudget(): Promise<void> {
    if (!this.watched) await this.deps.usage.assertWithinBudget(this.hold.accountId);
  }

  private async record(
    account: AccountRow,
    startedAt: number,
    failure: ConnectorError | null,
    emptyPull: boolean,
  ): Promise<void> {
    const { database, usage, minuteMs } = this.deps;
    const now = Date.now();
    const used = await usage.usedThisMonth(account.id);
    const issue = (failure ?? this.conversations.issue)?.toIssue() ?? null;
    if (issue?.retryAt !== undefined)
      issue.retryAt = trustedRetryAt({ ...issue, retryAt: issue.retryAt }, now);
    const failures = failure ? account.messages_failures + 1 : 0;
    const live = this.watch?.live ?? false;
    const { active, idle } = this.capability.pollSeconds;
    const usual = live ? PUSH_FALLBACK_MINUTES : (this.watched ? active : idle) / 60;
    const minutes = emptyPull ? EMPTY_PULL_MINUTES : usual;
    const nextAt = nextMessagesAt({
      now,
      minuteMs,
      intervalMs: minutes * minuteMs,
      issue: failure && issue,
      failures,
    });
    if (failure && issue && !issue.retryAt) issue.retryAt = Math.round(nextAt);
    const receiving = live ? "live" : "polling";
    await database.write((db) => {
      const latest = getAccount(db, account.id);
      // 收到一半用户放宽了上限：不能记成用完，否则要等到下个月。
      if (failure?.detail === BUDGET_DETAIL && latest && !budgetIssue(latest, used, now)) {
        this.pulled = true;
        return;
      }
      finishMessages(db, this.hold, account, {
        state: failure ? "stopped" : receiving,
        issue,
        failures,
        checkedAt: failure ? null : startedAt,
        nextAt,
      });
    }, undefined);
  }

  /** 正常时一两分钟就有一次，只在情况有变化时记。 */
  private log(
    account: AccountRow,
    startedAt: number,
    received: number,
    failure: ConnectorError | null,
  ): void {
    const { logger } = this.deps;
    const scope = {
      connector: this.connector,
      account: account.id,
      elapsedMs: Date.now() - startedAt,
    };
    if (failure) {
      if (readMessagesIssue(account)?.code !== failure.code)
        logger.warn(undefined, "connector messages not received", {
          ...scope,
          ...failureFields(failure),
        });
    } else if (account.messages_failures > 0 || account.messages_checked_at === null)
      logger.info(undefined, "connector messages received", { ...scope, messages: received });
  }
}
