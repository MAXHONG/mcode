import { ConnectorError } from "@mcode/shared";
import type {
  ConnectorMessaging,
  MessagingAccount,
  MessagingAccountRef,
} from "#src/connectors/messages.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { untilAborted } from "./abort.js";
import { canRead, findAccount } from "./accountState.js";
import type { ChangeNotifier } from "./changeNotifier.js";
import { type ConversationRow, findConversation } from "./conversationStore.js";
import type { InboxDatabase, InboxDb } from "./database.js";
import { failureFields } from "./failure.js";
import type { InboxHooks } from "./hooks.js";
import { findItem, type ItemRow, scopeOf } from "./itemStore.js";
import {
  getMessage,
  listMessages,
  listRefreshable,
  type MessageRow,
  type MessageScope,
  noteRefreshed,
} from "./messageStore.js";
import { addHistory, applyRefresh, retentionStart } from "./receiving.js";
import { readSettings } from "./settingsStore.js";
import { CLOCK_ERROR_MS } from "./timings.js";

/** 发送之前看一眼最新的，等太久就不等了。 */
const LATEST_TIMEOUT_MS = 10_000;
const READ_TIMEOUT_MS = 20_000;
/** 打开事项时，之前的对话少于这么多就去平台补，补到一次这么多。 */
const MIN_CONTEXT = 10;
const CONTEXT_MESSAGES = 20;
/** 写摘要时一批读多少、最多读几批；很热闹的群一周也够了。 */
const RANGE_MESSAGES = 200;
const MAX_RANGE_READS = 20;
const RANGE_TIMEOUT_MS = 60_000;
/** 界面每次读取都会来看一遍；同一段对话隔这么久才再问平台要更早的，失败了也一样。 */
const CONTEXT_RETRY_MS = 5 * 60_000;
/** 发送之前看最新的这么多条。 */
const LATEST_MESSAGES = 50;

interface RemoteMessagesDependencies {
  database: InboxDatabase;
  messaging: ConnectorMessaging;
  hooks: InboxHooks;
  notifier: ChangeNotifier;
  logger: ServiceLogger;
}

/** 定时收取之外，按需要到平台里读：翻更早的、核对有没有编辑或撤回。 */
export class RemoteMessages {
  private readonly closing = new AbortController();
  private readonly checking = new Map<string, Promise<void>>();
  /** 平台说没有更早的了。只记在内存里，重启后再问一次也没关系。 */
  private readonly exhausted = new Set<string>();
  private readonly contextAskedAt = new Map<string, number>();

  constructor(private readonly deps: RemoteMessagesDependencies) {}

  /**
   * 看一个事项最近的消息有没有被编辑或撤回，之前的对话太少时补一些。打开事项时在后台做；
   * 起草之前可以等它。读不到时只记日志，不抛错。
   */
  check(itemId: string): Promise<void> {
    const running = this.checking.get(itemId);
    if (running) return running;
    const work = this.checkItem(itemId)
      .catch((error: unknown) => {
        this.deps.logger.warn(undefined, "inbox messages not checked", {
          item: itemId,
          ...failureFields(error),
        });
      })
      .finally(() => this.checking.delete(itemId));
    this.checking.set(itemId, work);
    return work;
  }

  /** 本机没有更早的了，到平台里读一批。返回有没有读到。 */
  async loadEarlier(
    account: MessagingAccount,
    scope: MessageScope,
    limit: number,
  ): Promise<boolean> {
    const { database, messaging, hooks } = this.deps;
    const signal = this.limited(READ_TIMEOUT_MS);
    const start = await database.read((db) => {
      const conversation = findConversation(db, scope.conversationId);
      const oldest = oldestMessage(db, scope);
      return conversation && oldest ? { conversation, before: oldest.sent_at } : null;
    }, null);
    if (!start) return false;
    const { conversation, before } = start;
    const messages = await untilAborted(
      messaging.history(
        refOf(account),
        {
          conversationId: conversation.remote_id,
          threadId: scope.threadId,
          before,
          limit,
        },
        signal,
      ),
      signal,
    );
    const added = await database.write(
      (db) => addHistory(db, conversation, messages, { hooks, now: Date.now() }),
      false,
    );
    if (!added) this.exhausted.add(keyOf(scope));
    return added;
  }

  /**
   * 从 range.to 往前读到 range.from，写摘要用。返回有没有读全：批数有上限，
   * 话题里的回复要逐个话题去读，这里读不到。
   */
  async loadRange(
    conversation: ConversationRow,
    range: { from: number; to: number },
    signal: AbortSignal,
  ): Promise<boolean> {
    const { database, messaging, hooks } = this.deps;
    const account = await findAccount(messaging, conversation.account_id);
    if (!canRead(account)) return false;
    let threaded = false;
    let before = range.to;
    for (let reads = 0; reads < MAX_RANGE_READS; reads += 1) {
      const limited = AbortSignal.any([signal, this.limited(RANGE_TIMEOUT_MS)]);
      const messages = await untilAborted(
        messaging.history(
          refOf(account),
          { conversationId: conversation.remote_id, threadId: null, before, limit: RANGE_MESSAGES },
          limited,
        ),
        limited,
      );
      await database.write(
        (db) => addHistory(db, conversation, messages, { hooks, now: Date.now() }),
        false,
      );
      threaded ||= messages.some((message) => message.threadId !== null);
      const oldest = Math.min(...messages.map((message) => message.sentAt));
      // 没有更早的了。
      if (messages.length === 0 || oldest <= range.from) return !threaded;
      if (oldest >= before) return false;
      before = oldest;
    }
    return false;
  }

  /** 平台上可能还有更早的；超过保留期的不去读，读了也存不下来。 */
  mayHaveEarlier(
    account: MessagingAccount | null,
    scope: MessageScope,
    oldest: MessageRow | null,
    keptSince: number,
  ): boolean {
    if (!oldest || oldest.sent_at <= keptSince) return false;
    return canRead(account) && !this.exhausted.has(keyOf(scope));
  }

  /**
   * 以本人名义发送之前再读一次最新的几条：收取有间隔，电脑刚醒来时还会落后很多，本人可能已经在平台上
   * 回过了，对方也可能又说了话、改了或撤回了。读不到时只记日志，按已经收到的判断；正在退出时抛错。
   */
  async readLatest(
    account: MessagingAccountRef,
    scope: Pick<MessageScope, "conversationId" | "threadId">,
  ): Promise<void> {
    const { database, messaging, hooks, notifier, logger } = this.deps;
    try {
      const conversation = await database.read(
        (db) => findConversation(db, scope.conversationId),
        null,
      );
      if (!conversation) return;
      const signal = this.limited(LATEST_TIMEOUT_MS);
      const messages = await untilAborted(
        messaging.history(
          account,
          {
            conversationId: conversation.remote_id,
            threadId: scope.threadId,
            before: Date.now() + CLOCK_ERROR_MS,
            limit: LATEST_MESSAGES,
          },
          signal,
        ),
        signal,
      );
      const changed = await database.write(
        (db) => addHistory(db, conversation, messages, { hooks, now: Date.now() }),
        false,
      );
      if (changed) notifier.changed();
    } catch (error) {
      this.closing.signal.throwIfAborted();
      logger.warn(undefined, "inbox latest messages not read", {
        account: account.accountId,
        ...failureFields(error),
      });
    }
  }

  async close(): Promise<void> {
    this.closing.abort(new ConnectorError("interrupted"));
    await Promise.all(this.checking.values());
  }

  private async checkItem(itemId: string): Promise<void> {
    const { database, messaging, notifier } = this.deps;
    const now = Date.now();
    const plan = await database.read((db) => planCheck(db, itemId, now), null);
    if (!plan) return;
    const { conversation, scope, stale } = plan;
    const needsContext = plan.needsContext && this.shouldAskContext(scope, now);
    if (stale.length === 0 && !needsContext) return;
    const account = await findAccount(messaging, conversation.account_id);
    if (!canRead(account)) return;
    let changed = false;
    if (stale.length > 0)
      changed = await this.refresh(
        refOf(account),
        conversation,
        stale,
        this.limited(READ_TIMEOUT_MS),
      );
    // 没有更早的了也要让界面知道，好去掉“更早的消息”。
    if (needsContext) {
      this.contextAskedAt.set(keyOf(scope), now);
      await this.loadEarlier(account, scope, CONTEXT_MESSAGES);
      changed = true;
    }
    if (changed) notifier.changed();
  }

  private shouldAskContext(scope: MessageScope, now: number): boolean {
    const key = keyOf(scope);
    const waited = Math.abs(now - (this.contextAskedAt.get(key) ?? 0));
    return !this.exhausted.has(key) && waited >= CONTEXT_RETRY_MS;
  }

  private async refresh(
    account: MessagingAccountRef,
    conversation: ConversationRow,
    messages: readonly MessageRow[],
    signal: AbortSignal,
  ): Promise<boolean> {
    const { database, messaging, hooks } = this.deps;
    // 先记下核对时间：几个窗口同时打开同一个事项时只问一次，失败了也不马上重试。
    await database.write((db) => noteRefreshed(db, messages, Date.now()), undefined);
    const results = await untilAborted(
      messaging.refresh(
        account,
        messages.map((row) => ({
          conversationId: conversation.remote_id,
          messageId: row.remote_id,
        })),
        signal,
      ),
      signal,
    );
    const changed = await database.write(
      (db) => applyRefresh(db, conversation, messages, results, { hooks, now: Date.now() }),
      false,
    );
    if (changed) hooks.jobsQueued();
    return changed;
  }

  private limited(timeoutMs: number): AbortSignal {
    return AbortSignal.any([this.closing.signal, AbortSignal.timeout(timeoutMs)]);
  }
}

interface CheckPlan {
  conversation: ConversationRow;
  scope: MessageScope;
  /** 隔了一阵没有核对过的。 */
  stale: MessageRow[];
  needsContext: boolean;
}

function planCheck(db: InboxDb, itemId: string, now: number): CheckPlan | null {
  const item = findItem(db, itemId);
  const conversation = item && findConversation(db, item.conversation_id);
  if (!item || !conversation) return null;
  const scope = scopeOf(db, item);
  return {
    conversation,
    scope,
    stale: listRefreshable(db, item.id, now),
    needsContext: hasLittleContext(db, item, scope, retentionStart(readSettings(db), now)),
  };
}

function hasLittleContext(
  db: InboxDb,
  item: ItemRow,
  scope: MessageScope,
  keptSince: number,
): boolean {
  const first = getMessage(db, item.first_message_id);
  if (!first || first.sent_at <= keptSince) return false;
  const earlier = listMessages(db, scope, { before: first, limit: MIN_CONTEXT });
  return earlier.length < MIN_CONTEXT && (earlier[0]?.sent_at ?? first.sent_at) > keptSince;
}

function oldestMessage(db: InboxDb, scope: MessageScope): MessageRow | null {
  const row = db
    .prepare(
      `SELECT id FROM messages
      WHERE conversation_id = ? AND (thread_id IS ? OR item_id = ?)
      ORDER BY sent_at, rowid LIMIT 1`,
    )
    .get(scope.conversationId, scope.threadId, scope.itemId) as { id: string } | undefined;
  return row ? getMessage(db, row.id) : null;
}

function keyOf(scope: MessageScope): string {
  return `${scope.conversationId}\n${scope.threadId ?? ""}`;
}

function refOf(account: MessagingAccount): MessagingAccountRef {
  return { connector: account.connector, accountId: account.accountId };
}
