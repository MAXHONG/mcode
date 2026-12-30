import { setTimeout as delay } from "node:timers/promises";
import { ConnectorError } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { untilAborted } from "./abort.js";
import type { AccountSessions } from "./accountSessions.js";
import { listAccounts } from "./accountStore.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import type { ConnectorsDatabase } from "./database.js";
import { failureFields, toConnectorError } from "./failure.js";
import type { InboxLink } from "./inboxLink.js";
import { listLeases, liveAccounts } from "./leaseStore.js";
import type {
  ConnectorAgents,
  ConnectorMessages,
  ConnectorMessaging,
  MessagingAccountRef,
  RemoteMessageNow,
  RemoteSendResult,
} from "./messages.js";
import { markWatched } from "./messageStore.js";
import { messagingAccounts } from "./messagingAccounts.js";
import type { ConnectorsTimings } from "./timings.js";

/** 平台收下之后，过这么多秒各查一次有没有送达：依次隔 1、2、4、8、15 秒。 */
const CONFIRM_AT_SECONDS = [1, 3, 7, 15, 30];
const CONFIRM_TIMEOUT_SECONDS = 5;
/** 驱动一次最多查这么多条。 */
const MAX_REFRESH = 50;

interface MessagingDependencies {
  registry: ConnectorRegistry;
  database: ConnectorsDatabase;
  sessions: AccountSessions;
  inbox: InboxLink;
  timings: ConnectorsTimings;
  logger: ServiceLogger;
  /** 让协调者马上看一次库。 */
  wake(): void;
}

type MessagesTask<T> = (messages: ConnectorMessages, signal: AbortSignal) => Promise<T>;

/** 收件箱用到的那一面。收消息由 SyncCoordinator 驱动；这里的都是用户发起、直接执行的。 */
export function createConnectorMessaging(deps: MessagingDependencies): ConnectorMessaging {
  const { registry, database, sessions, inbox, timings, logger } = deps;
  const secondMs = timings.minuteMs / 60;
  let watchedAt = 0;

  /** 对外只有 ConnectorError；调用方自己取消的报 interrupted。 */
  function toFailure(error: unknown, operation: string, signal: AbortSignal): ConnectorError {
    if (signal.aborted && !(error instanceof ConnectorError))
      return new ConnectorError("interrupted");
    return toConnectorError(error, operation, logger);
  }

  const withMessages = <T>(
    account: MessagingAccountRef,
    feature: "messages" | "send",
    signal: AbortSignal,
    task: MessagesTask<T>,
  ) =>
    sessions.messages(account.accountId, feature, signal, async (messages, either, row) => {
      if (row.connector_id !== account.connector) throw new ConnectorError("not-found");
      return task(messages, either);
    });

  async function read<T>(
    operation: string,
    account: MessagingAccountRef,
    signal: AbortSignal,
    task: MessagesTask<T>,
  ): Promise<T> {
    try {
      return await withMessages(account, "messages", signal, task);
    } catch (error) {
      throw toFailure(error, operation, signal);
    }
  }

  /**
   * 以本人名义发出去。交给驱动之前出的错，和驱动抛的 ConnectorError，都表示确定没有发出，
   * 原样抛出；超时、中止、会话被关和其他任何错误都说不清，返回 unknown，由用户到平台核对。
   */
  async function deliver(
    operation: string,
    account: MessagingAccountRef,
    signal: AbortSignal,
    act: MessagesTask<RemoteSendResult>,
  ): Promise<RemoteSendResult> {
    let handedOver = false;
    try {
      return await withMessages(account, "send", signal, async (messages, either) => {
        handedOver = true;
        const result = await act(messages, either);
        return result.state === "accepted" ? confirm(messages, result.receipt, either) : result;
      });
    } catch (error) {
      if (!handedOver) throw toFailure(error, operation, signal);
      // 会话被关掉时请求也以 interrupted 结束，那时可能已经发出去了。
      const refused = error instanceof ConnectorError && error.code !== "interrupted";
      if (refused && !signal.aborted) throw error;
      logger.warn(undefined, "connector send outcome unknown", {
        connector: account.connector,
        account: account.accountId,
        operation,
        ...failureFields(error),
      });
      return { state: "unknown" };
    }
  }

  /** 查不到结果时一直到最后一次才放弃；只有平台明确说拒收才算没有发出。 */
  async function confirm(
    messages: ConnectorMessages,
    accepted: string,
    signal: AbortSignal,
  ): Promise<RemoteSendResult> {
    const startedAt = performance.now();
    let receipt = accepted;
    for (const seconds of CONFIRM_AT_SECONDS) {
      if (!messages.confirmSend) break;
      const wait = seconds * secondMs - (performance.now() - startedAt);
      await delay(Math.max(0, wait), undefined, { signal });
      const timeout = AbortSignal.timeout(CONFIRM_TIMEOUT_SECONDS * secondMs);
      const either = AbortSignal.any([signal, timeout]);
      try {
        const result = await untilAborted(messages.confirmSend(receipt, either), either);
        if (result.state === "sent") return result;
        if (result.state === "accepted") receipt = result.receipt;
      } catch (error) {
        if (signal.aborted) throw error;
        if (error instanceof ConnectorError && error.code === "message-refused") throw error;
      }
    }
    return { state: "unknown" };
  }

  function agentsOf(messages: ConnectorMessages): ConnectorAgents {
    if (!messages.agents) throw new ConnectorError("invalid-request");
    return messages.agents;
  }

  return {
    attach: (sink) => {
      const detach = inbox.attach(sink);
      return () => {
        detach();
        deps.wake();
      };
    },

    accounts: async () => {
      try {
        const { rows, leases } = await database.read(
          (db) => ({ rows: listAccounts(db), leases: listLeases(db) }),
          { rows: [], leases: [] },
        );
        await Promise.all(rows.map((row) => registry.settled(row.connector_id)));
        return messagingAccounts(
          registry,
          rows,
          liveAccounts(leases, timings.leaseStaleMs),
          Date.now(),
        );
      } catch (error) {
        throw toConnectorError(error, "list-messaging-accounts", logger);
      }
    },

    watching: () => {
      const now = Date.now();
      // 界面每次读取都会来，半分钟写一次库就够。
      if (!inbox.sink || Math.abs(now - watchedAt) < timings.minuteMs / 2) return;
      watchedAt = now;
      database
        .write((db) => markWatched(db, now), undefined)
        .then(deps.wake, (error: unknown) =>
          logger.warn(undefined, "inbox activity not saved", failureFields(error)),
        );
    },

    history: (account, input, signal) =>
      read("read-history", account, signal, (messages, either) => messages.history(input, either)),

    refresh: (account, refs, signal) =>
      read("refresh-messages", account, signal, async (messages, either) => {
        const found: RemoteMessageNow[] = [];
        for (let from = 0; from < refs.length; from += MAX_REFRESH)
          found.push(...(await messages.refresh(refs.slice(from, from + MAX_REFRESH), either)));
        return found;
      }),

    send: (account, input, signal) =>
      deliver("send-message", account, signal, (messages, either) => messages.send(input, either)),

    searchAgents: (account, query, signal) =>
      read("search-agents", account, signal, async (messages, either) =>
        agentsOf(messages).search(query, either),
      ),

    askAgent: (account, input, signal) =>
      deliver("ask-agent", account, signal, async (messages, either) =>
        agentsOf(messages).ask(input, either),
      ),

    agentReplies: (account, input, signal) =>
      read("read-agent-replies", account, signal, async (messages, either) =>
        agentsOf(messages).replies(input, either),
      ),
  };
}
