import {
  ConnectorError,
  INBOX_LIMITS,
  InboxError,
  type InboxSend,
  type InboxSendInput,
} from "@mcode/shared";
import type {
  ConnectorMessaging,
  MessagingAccountRef,
  RemoteSendResult,
} from "#src/connectors/messages.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { untilAborted } from "./abort.js";
import { requireSending } from "./accountState.js";
import type { ChangeNotifier } from "./changeNotifier.js";
import { ensureAccount, findConversation } from "./conversationStore.js";
import type { InboxDatabase, InboxDb } from "./database.js";
import { failureFields, issueOf } from "./failure.js";
import { requireItem } from "./itemStore.js";
import type { JsonReader } from "./jsonColumns.js";
import type { RemoteMessages } from "./remoteMessages.js";
import { admitReply, requireSeen } from "./replyAdmission.js";
import {
  expireSends,
  findSend,
  finishSend,
  insertSend,
  insertSentMessage,
  nextExpiry,
  type SendOutcome,
  type SendRow,
  toSend,
} from "./sendStore.js";
import type { InboxTimings } from "./timings.js";

/** 退出时给正在发送的一点时间写下结果，再中止。 */
const CLOSE_GRACE_MS = 5_000;
/** 总时限按墙上的钟算：电脑休眠时定时器不走，醒来后隔这么久就要发现已经过了时限。 */
const CLOCK_CHECK_MS = 500;

export interface SenderDependencies {
  database: InboxDatabase;
  messaging: ConnectorMessaging;
  remote: Pick<RemoteMessages, "readLatest">;
  notifier: ChangeNotifier;
  json: JsonReader;
  logger: ServiceLogger;
  timings: InboxTimings;
}

/** 自动回复和问智能体用。同一个 requestId 只发一次，重复调用返回已有状态。 */
export type SendTextInput = {
  requestId: string;
  account: MessagingAccountRef;
  text: string;
  /** 用户点确认的时候，或规则决定要回的时候；总时限从这里算起。 */
  startedAt: number;
  /**
   * 和“正在发送”写在同一个事务里：核对次数、登记问题。抛错就不发送，什么都不留下。
   * 返回交给平台的去重值。requestId 已经用过时不会调用。
   */
  admit(db: InboxDb, now: number): string;
} & (
  | {
      kind: "auto-reply";
      conversationId: string;
      itemId: string;
      threadId: string | null;
      replyTo: string | null;
    }
  | { kind: "agent"; agentId: string }
);

/** 登记之后怎么交给平台。 */
interface Delivery {
  threadId: string | null;
  /** 到平台读一次最新的消息。读不到时照常发送，不抛错。 */
  refresh?(): Promise<void>;
  /** 交给平台之前最后一次读库时再核对一遍，抛错就不发。 */
  verify?(db: InboxDb): void;
  send(signal: AbortSignal): Promise<RemoteSendResult>;
}

/**
 * 发送的唯一出口。先落库再调用平台；不知道有没有发出时停在“不确定”，任何情况都不自动重发。
 */
export class MessageSender {
  private readonly active = new Map<string, { abort: AbortController; done: Promise<unknown> }>();
  private expiryTimer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(private readonly deps: SenderDependencies) {}

  /** 用户在确认框里点了发送。 */
  async confirm(input: InboxSendInput): Promise<InboxSend> {
    const { database, json, messaging, remote } = this.deps;
    // 从点下去那一刻算起；后面每一步都可能停在休眠里。
    const now = Date.now();
    const known = await database.read(
      (db) => ({
        send: findSend(db, input.requestId),
        accountId: findConversation(db, requireItem(db, input.itemId).conversation_id)?.account_id,
      }),
      null,
    );
    if (!known?.accountId) throw new InboxError("not-found");
    if (known.send) return replay(known.send, input, json);
    const account = await requireSending(messaging, known.accountId);

    const admitted = await database.write((db) => {
      expireSends(db, now);
      const existing = findSend(db, input.requestId);
      return existing
        ? { row: existing, target: null }
        : admitReply(db, input, { connector: account.connector, json, now });
    }, null);
    if (!admitted) throw new InboxError("not-found");
    const { row, target } = admitted;
    if (!target) return replay(row, input, json);
    const { conversation, threadId, replyTo } = target;
    return this.deliver(row, {
      threadId,
      // 收取有间隔：对方可能刚说了“先别寄”，本人也可能刚在手机上回过。
      refresh: () =>
        remote.readLatest(target.account, { conversationId: conversation.id, threadId }),
      verify: (db) => requireSeen(db, input),
      send: (signal) =>
        messaging.send(
          target.account,
          {
            conversationId: conversation.remote_id,
            replyTo,
            threadId,
            text: row.text,
            idempotencyKey: row.idempotency_key,
          },
          signal,
        ),
    });
  }

  async sendText(input: SendTextInput): Promise<InboxSend> {
    const { database, json, messaging } = this.deps;
    const { account, text, requestId, startedAt: now } = input;
    if (text.trim() === "") throw new InboxError("text-empty");
    if (text.length > INBOX_LIMITS.maxSendChars) throw new InboxError("text-too-long");
    const { row, conversation } = await database.create((db) => {
      expireSends(db, now);
      const existing = findSend(db, requestId);
      if (existing) return { row: existing, conversation: undefined };
      const replying = input.kind === "auto-reply";
      const found = replying ? findConversation(db, input.conversationId) : null;
      if (replying && found?.account_id !== account.accountId) throw new InboxError("not-found");
      ensureAccount(db, account, now);
      const idempotencyKey = input.admit(db, now);
      const send = insertSend(
        db,
        {
          request_id: requestId,
          kind: input.kind,
          account_id: account.accountId,
          conversation_id: found?.id ?? null,
          item_id: replying ? input.itemId : null,
          draft_id: null,
          last_message_id: null,
          text,
          idempotency_key: idempotencyKey,
        },
        now,
      );
      return { row: send, conversation: found };
    });
    if (conversation === undefined) return toSend(row, json, now);
    const body = { text, idempotencyKey: row.idempotency_key };
    if (input.kind === "agent")
      return this.deliver(row, {
        threadId: null,
        send: (signal) => messaging.askAgent(account, { agentId: input.agentId, ...body }, signal),
      });
    const { threadId, replyTo } = input;
    const conversationId = conversation!.remote_id;
    return this.deliver(row, {
      threadId,
      send: (signal) =>
        messaging.send(account, { conversationId, replyTo, threadId, ...body }, signal),
    });
  }

  /** 不确定的，用户到平台里看过之后告诉结果。 */
  async resolve(input: { requestId: string; delivered: boolean }): Promise<InboxSend> {
    const { database, json, notifier } = this.deps;
    const now = Date.now();
    const row = await database.write((db) => {
      expireSends(db, now);
      const send = findSend(db, input.requestId);
      if (!send) return null;
      if (send.status === (input.delivered ? "sent" : "failed")) return send;
      if (send.status === "sending") throw new InboxError("busy");
      if (send.status !== "unknown") throw new InboxError("conflict");
      const outcome: SendOutcome = input.delivered
        ? { status: "sent", remoteMessageId: null }
        : { status: "failed", issue: null };
      return finishSend(db, input.requestId, outcome, now);
    }, null);
    if (!row) throw new InboxError("not-found");
    notifier.changed();
    return toSend(row, json, now);
  }

  /** 打开库之后：上次退出时正在发送的，到时间改成“不确定”，并让界面看到。 */
  async recover(): Promise<void> {
    const { database, notifier } = this.deps;
    const now = Date.now();
    const at = await database.write((db) => {
      if (expireSends(db, now)) notifier.changed();
      return nextExpiry(db);
    }, null);
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    this.expiryTimer = null;
    if (at === null || this.closed) return;
    this.expiryTimer = setTimeout(
      () => {
        this.recover().catch((error: unknown) => this.logFailure("recover-sends", error));
      },
      Math.max(at - now, 0) + 1_000,
    );
    this.expiryTimer.unref();
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.expiryTimer) clearTimeout(this.expiryTimer);
    const sending = [...this.active.values()];
    if (sending.length === 0) return;
    const grace = setTimeout(() => {
      for (const { abort } of sending) abort.abort(new ConnectorError("interrupted"));
    }, CLOSE_GRACE_MS);
    await Promise.allSettled(sending.map(({ done }) => done));
    clearTimeout(grace);
  }

  private deliver(row: SendRow, delivery: Delivery): Promise<InboxSend> {
    this.deps.notifier.changed();
    const abort = new AbortController();
    const timer = setInterval(
      () => {
        if (this.isOverdue(row)) abort.abort(timedOut());
      },
      Math.min(CLOCK_CHECK_MS, this.deps.timings.sendTimeoutMs),
    );
    const done = this.run(row, delivery, abort.signal).finally(() => {
      clearInterval(timer);
      this.active.delete(row.request_id);
      this.deps.notifier.changed();
    });
    this.active.set(row.request_id, { abort, done });
    if (this.closed) abort.abort(new ConnectorError("interrupted"));
    return done;
  }

  private isOverdue(row: SendRow): boolean {
    return Math.abs(Date.now() - row.started_at) >= this.deps.timings.sendTimeoutMs;
  }

  private async run(row: SendRow, delivery: Delivery, signal: AbortSignal): Promise<InboxSend> {
    const { database, json, logger } = this.deps;
    const startedAt = performance.now();
    const prepare = async () => {
      await delivery.refresh?.();
      const held = await database.read((db) => {
        // 别的进程可能已经把它算作中断，用户也可能已经处理了，这时不能再发。
        if (findSend(db, row.request_id)?.status !== "sending") return false;
        delivery.verify?.(db);
        return true;
      }, false);
      if (!held) throw new InboxError("conflict");
      // 刚从休眠里醒来的，早就过了用户点下去的时候。放在最后：上面每一步都可能停在休眠里。
      if (this.isOverdue(row)) throw timedOut();
    };
    const outcome = await attempt(prepare, () => delivery.send(signal), signal);
    const now = Date.now();
    const finished = await database.write((db) => {
      const saved = finishSend(db, row.request_id, outcome, now);
      if (saved?.status === "sent") insertSentMessage(db, saved, delivery.threadId, now);
      return saved;
    }, null);
    const issue = outcome.status === "failed" ? outcome.issue : null;
    logger.info(undefined, "inbox send finished", {
      request: row.request_id,
      kind: row.kind,
      account: row.account_id,
      status: outcome.status,
      durationMs: Math.round(performance.now() - startedAt),
      ...(issue ? { code: issue.connector?.code ?? issue.code } : {}),
      ...(issue?.connector?.traceId ? { traceId: issue.connector.traceId } : {}),
    });
    // 等结果时账号被移除了，库里已经没有这一条。
    return toSend(finished ?? { ...row, status: outcome.status, finished_at: now }, json, now);
  }

  private logFailure(operation: string, error: unknown): void {
    this.deps.logger.warn(undefined, "inbox background work failed", {
      operation,
      ...failureFields(error),
    });
  }
}

/**
 * 只有两种情况算“没有发出”：还没有开始发送，或连接器说确定没有发出。
 * 超时、中止和说不清的错误都可能已经发出去了。
 */
async function attempt(
  prepare: () => Promise<void>,
  send: () => Promise<RemoteSendResult>,
  signal: AbortSignal,
): Promise<SendOutcome> {
  try {
    await untilAborted(prepare(), signal);
  } catch (error) {
    return { status: "failed", issue: issueOf(signal.aborted ? signal.reason : error) };
  }
  try {
    const result = await untilAborted(send(), signal);
    return result.state === "sent"
      ? { status: "sent", remoteMessageId: result.messageId }
      : { status: "unknown" };
  } catch (error) {
    return error instanceof ConnectorError && !signal.aborted
      ? { status: "failed", issue: issueOf(error) }
      : { status: "unknown" };
  }
}

function timedOut(): Error {
  return new Error("send timed out");
}

/** 界面重复提交时返回已有状态；同一个 requestId 用在别的事项上说明调用方弄错了。 */
function replay(row: SendRow, input: InboxSendInput, json: JsonReader): InboxSend {
  if (row.item_id !== input.itemId) throw new InboxError("conflict");
  return toSend(row, json, Date.now());
}
