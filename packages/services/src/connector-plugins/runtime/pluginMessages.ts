import { setTimeout as delay } from "node:timers/promises";
import { type ConnectorDescriptor, ConnectorError, type ConnectorIssueCode } from "@mcode/shared";
import type {
  ConnectorMessages,
  RemoteSendInput,
  RemoteSendResult,
  RemoteWatchHandlers,
} from "#src/connectors/messages.js";
import type { AccountProcess } from "./accountProcess.js";
import { pageOf } from "./documentSchemas.js";
import {
  conversationSchema,
  emptySchema,
  gapsSchema,
  historySchema,
  messageSchema,
  refreshedSchema,
  sendResultSchema,
} from "./messageSchemas.js";
import { eachPage } from "./pluginDocuments.js";
import { MethodMissingError } from "./wireErrors.js";

type MessagingCapabilities = NonNullable<ConnectorDescriptor["capabilities"]["messages"]>;

const MAX_WATCH_RETRY_MS = 60_000;
/** 平台可能说几天后再试；隔一小时还是试一次。 */
const MAX_PAUSE_MS = 60 * 60_000;
/** 提醒只触发补拉，一秒最多一次。 */
const ACTIVITY_INTERVAL_MS = 1_000;

const conversationPage = pageOf(conversationSchema, {});
const messagePage = pageOf(messageSchema, { gaps: gapsSchema });

/**
 * 连接器明确回答的这些错误，才能说“确定没有发出去”。其余的（断网、平台故障、超时、进程退出）
 * 都可能是发出以后才出的错。
 */
const NOT_SENT: ReadonlySet<ConnectorIssueCode> = new Set([
  "message-refused",
  "signed-out",
  "permission-missing",
  "blocked-by-admin",
  "rate-limited",
  "quota-exceeded",
  "credential-unavailable",
  "not-found",
  "invalid-request",
]);

/** 收消息的订阅遇到这些，过一会儿再连；其余的交给核心改为定时收取。 */
const RETRY_WATCH: ReadonlySet<ConnectorIssueCode> = new Set([
  "offline",
  "platform-failed",
  "platform-changed",
  "connector-failed",
  "rate-limited",
]);

export function createPluginMessages(
  account: AccountProcess,
  { receive, send }: MessagingCapabilities,
): ConnectorMessages {
  return {
    async *listConversations(signal) {
      const pages = eachPage(
        account,
        signal,
        "messages/listConversations",
        conversationPage,
        (cursor) => ({ cursor }),
      );
      for await (const { items } of pages) yield items;
    },
    async *poll({ from, to }, signal) {
      const pages = eachPage(account, signal, "messages/poll", messagePage, (cursor) => ({
        from,
        to,
        cursor,
      }));
      for await (const { items, gaps } of pages) yield { messages: items, gaps };
    },
    async history({ conversationId, threadId, before, limit }, signal) {
      const params = { conversationId, threadId, before, limit };
      const { items } = await account.call("messages/history", params, historySchema, {
        signal,
        priority: "interactive",
      });
      return items.sort((left, right) => left.sentAt - right.sentAt).slice(-limit);
    },
    async refresh(messages, signal) {
      const refs = messages.map(({ conversationId, messageId }) => ({ conversationId, messageId }));
      const { items } = await account.call(
        "messages/refresh",
        { messages: refs },
        refreshedSchema,
        { signal },
      );
      return items;
    },
    ...(receive === "push"
      ? {
          watch: (handlers: RemoteWatchHandlers, signal: AbortSignal) =>
            watch(account, handlers, signal),
        }
      : {}),
    async send(input, signal) {
      if (!send) throw new ConnectorError("permission-missing");
      return sendMessage(account, input, signal);
    },
    async confirmSend(receipt, signal) {
      try {
        return await account.call("messages/confirmSend", { receipt }, sendResultSchema, {
          signal,
          priority: "interactive",
        });
      } catch (error) {
        if (error instanceof MethodMissingError) return { state: "accepted", receipt };
        throw error;
      }
    },
  };
}

async function sendMessage(
  account: AccountProcess,
  { conversationId, replyTo, threadId, text, idempotencyKey }: RemoteSendInput,
  signal: AbortSignal,
): Promise<RemoteSendResult> {
  let handedOver = false;
  try {
    return await account.call(
      "messages/send",
      { conversationId, replyTo, threadId, text, idempotencyKey },
      sendResultSchema,
      {
        signal,
        timeoutMs: account.timings.sendMs,
        priority: "interactive",
        onWritten: () => {
          handedOver = true;
        },
      },
    );
  } catch (error) {
    const refused =
      error instanceof MethodMissingError ||
      (error instanceof ConnectorError && NOT_SENT.has(error.code));
    if (!handedOver || refused) throw error;
    return { state: "unknown" };
  }
}

/**
 * messages/watch 一直不回应，直到取消。提前回应、断开或进程退出都重新订阅；连接器被停下、
 * 平台拒绝订阅时抛错。
 */
async function watch(
  account: AccountProcess,
  handlers: RemoteWatchHandlers,
  signal: AbortSignal,
): Promise<void> {
  const release = account.hold();
  const { watchRetryMs } = account.timings;
  let wait = watchRetryMs;
  const activity = atMostEvery(ACTIVITY_INTERVAL_MS, () => handlers.onActivity());
  const watcher: RemoteWatchHandlers = {
    onActivity: activity.trigger,
    onState(state) {
      if (state === "live") wait = watchRetryMs;
      handlers.onState(state);
    },
  };
  account.watcher = watcher;
  try {
    while (!signal.aborted) {
      let retryAt: number | undefined;
      try {
        await account.use(signal, (process) =>
          process.request("messages/watch", {}, emptySchema, { signal }),
        );
      } catch (error) {
        if (signal.aborted) return;
        if (!(error instanceof ConnectorError) || !canRetry(error)) throw error;
        retryAt = error.retryAt;
      }
      handlers.onState("reconnecting");
      const pause = Math.max(wait, (retryAt ?? 0) - account.context.now());
      await delay(Math.min(pause, MAX_PAUSE_MS), null, { signal, ref: false }).catch(
        () => undefined,
      );
      wait = Math.min(wait * 2, MAX_WATCH_RETRY_MS);
    }
  } finally {
    activity.cancel();
    if (account.watcher === watcher) account.watcher = null;
    release();
  }
}

function canRetry(error: ConnectorError): boolean {
  if (error instanceof MethodMissingError) return false;
  // 反复出错被停下时带着恢复的时间；被停用、等用户允许时没有。
  if (error.code === "connector-disabled") return error.retryAt !== undefined;
  return RETRY_WATCH.has(error.code);
}

/** 第一次立即执行，间隔之内的合并成最后一次。 */
function atMostEvery(intervalMs: number, run: () => void) {
  let timer: NodeJS.Timeout | null = null;
  let missed = false;
  const open = () => {
    timer = null;
    if (missed) trigger();
  };
  const trigger = () => {
    if (timer) {
      missed = true;
      return;
    }
    missed = false;
    timer = setTimeout(open, intervalMs);
    timer.unref();
    run();
  };
  return {
    trigger,
    cancel() {
      if (timer) clearTimeout(timer);
    },
  };
}
