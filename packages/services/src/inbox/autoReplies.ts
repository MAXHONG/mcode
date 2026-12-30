import { createHash } from "node:crypto";
import {
  INBOX_LIMITS,
  type InboxAutoReplyEdit,
  type InboxAutoReplyRule,
  InboxError,
  type InboxIssue,
} from "@mcode/shared";
import type {
  ConnectorMessaging,
  MessagingAccount,
  MessagingAccountRef,
} from "#src/connectors/messages.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { findAccount, isDisabled, requireSending, sendingOf } from "./accountState.js";
import { isAnswerable, ruleEditSchema } from "./autoReplyConditions.js";
import {
  accountsWithRules,
  disableRule,
  enableRule,
  findRule,
  listRules,
  noteReplySent,
  planReply,
  type ReplyPlan,
  recordReply,
  removeRule,
  saveRule,
  stopAccountRules,
  stopUncertainRules,
} from "./autoReplyStore.js";
import type { ChangeNotifier } from "./changeNotifier.js";
import { ensureAccount } from "./conversationStore.js";
import type { InboxDatabase } from "./database.js";
import { failureFields, toPublicError } from "./failure.js";
import type { ArrivedMessage } from "./hooks.js";
import { parseInput } from "./inputSchemas.js";
import type { JsonReader } from "./jsonColumns.js";
import type { RemoteMessages } from "./remoteMessages.js";
import type { MessageSender } from "./sender.js";
import type { IInboxSettingsService } from "./settingsContract.js";

interface AutoRepliesDependencies {
  database: InboxDatabase;
  messaging: ConnectorMessaging;
  sender: Pick<MessageSender, "sendText">;
  remote: Pick<RemoteMessages, "readLatest">;
  notifier: ChangeNotifier;
  json: JsonReader;
  logger: ServiceLogger;
}

/**
 * 固定自动回复：唯一不逐条由用户确认的发送。文字是用户写好的原话，发不发只由规则决定。
 * 一条一条地处理：上一条不确定时，后面的要先看到规则已经停用。
 */
export class AutoReplies {
  readonly service: Pick<IInboxSettingsService, "listRules" | "editRule">;
  /** 刚收到、等这一段读完整再判断的消息，按账号分。 */
  private readonly arrived = new Map<string, string[]>();
  private tail: Promise<void> = Promise.resolve();
  private accountsQueued = false;
  private closed = false;

  constructor(private readonly deps: AutoRepliesDependencies) {
    this.service = {
      listRules: () => this.run("list-rules", () => this.list()),
      editRule: (input) =>
        this.run("edit-rule", async () => {
          await this.edit(parseInput(ruleEditSchema, input));
          this.deps.notifier.changed();
          return this.list();
        }),
    };
  }

  messagesArrived(account: MessagingAccountRef, messages: readonly ArrivedMessage[]): void {
    const now = Date.now();
    const answerable = messages.filter((message) => isAnswerable(message, now));
    if (answerable.length === 0) return;
    const waiting = this.arrived.get(account.accountId) ?? [];
    waiting.push(...answerable.map((message) => message.id));
    this.arrived.set(account.accountId, waiting);
  }

  rangeCompleted(account: MessagingAccountRef): void {
    const messageIds = this.arrived.get(account.accountId);
    if (!messageIds) return;
    this.arrived.delete(account.accountId);
    this.enqueue("auto-reply", async () => {
      const { database } = this.deps;
      // 绝大多数人没有规则，不用为每条消息开一个写事务。
      if (!(await database.read(accountsWithRules, NO_ACCOUNTS)).has(account.accountId)) return;
      for (const messageId of messageIds) {
        if (this.closed) return;
        await this.answer(account, messageId);
      }
    });
  }

  /** 退出登录、授权被收回时停用它的规则：重新登录之后要不要接着自动回复，由用户决定。 */
  accountsChanged(): void {
    if (this.accountsQueued) return;
    this.accountsQueued = true;
    this.enqueue("check-rule-accounts", async () => {
      this.accountsQueued = false;
      const { database, messaging } = this.deps;
      const watched = await database.read(accountsWithRules, NO_ACCOUNTS);
      if (watched.size === 0) return;
      const accounts = new Map(
        (await messaging.accounts()).map((account) => [account.accountId, account]),
      );
      for (const accountId of watched) {
        const issue = lostAccess(accounts.get(accountId));
        if (!issue) continue;
        const stopped = await database.write(
          (db) => stopAccountRules(db, accountId, issue, Date.now()),
          false,
        );
        if (stopped) this.noteStopped(accountId);
      }
    });
  }

  /** 正在发送的由 sender 决定等多久；没轮到的不再发。 */
  async close(): Promise<void> {
    this.closed = true;
    await this.tail;
  }

  private list(): Promise<InboxAutoReplyRule[]> {
    const { database, json } = this.deps;
    return database.write((db) => {
      stopUncertainRules(db, Date.now());
      return listRules(db, json);
    }, []);
  }

  private async edit(edit: InboxAutoReplyEdit): Promise<void> {
    const { database, messaging } = this.deps;
    if (edit.kind === "save") {
      const { rule, ruleId } = edit;
      if (rule.text.trim() === "") throw new InboxError("text-empty");
      if (rule.text.length > INBOX_LIMITS.maxAutoReplyChars) throw new InboxError("text-too-long");
      const account = await findAccount(messaging, rule.accountId);
      if (!account) throw new InboxError("not-found");
      // 刚授权、还没有收过消息的账号也可以先写好规则。
      await database.create((db) => {
        const now = Date.now();
        ensureAccount(db, account, now);
        saveRule(db, ruleId, rule, now);
      });
      return;
    }
    const { ruleId } = edit;
    if (edit.kind === "enable") {
      const rule = await database.read((db) => findRule(db, ruleId), null);
      if (!rule) throw new InboxError("not-found");
      await requireSending(messaging, rule.account_id);
    }
    const done = await database.write((db) => {
      if (edit.kind === "enable") enableRule(db, ruleId, edit.revision, Date.now());
      else if (edit.kind === "disable") disableRule(db, ruleId);
      else removeRule(db, ruleId);
      return true;
    }, false);
    if (!done) throw new InboxError("not-found");
  }

  private async answer(account: MessagingAccountRef, messageId: string): Promise<void> {
    const { database, json, messaging, notifier, remote, sender } = this.deps;
    const { accountId } = account;
    const { plan, stopped } = await database.write(
      (db) => planReply(db, accountId, messageId, { json, now: Date.now() }),
      { plan: null, stopped: false },
    );
    if (stopped) this.noteStopped(accountId);
    if (!plan) return;
    // 停用收取的不发。
    const sendAs = await findAccount(messaging, accountId);
    if (!sendAs || "unavailable" in sendingOf(sendAs)) return;
    // 读到的由下面登记时的那次判断来看。
    await remote.readLatest(account, plan);
    if (this.closed) return;

    const requestId = `auto-reply:${messageId}`;
    let admitted = false;
    const send = await sender
      .sendText({
        kind: "auto-reply",
        requestId,
        account,
        startedAt: Date.now(),
        text: plan.text,
        conversationId: plan.conversationId,
        itemId: plan.itemId,
        threadId: plan.threadId,
        replyTo: plan.replyTo,
        admit: (db, now) => {
          const { plan: again } = planReply(db, accountId, messageId, { json, now });
          if (!again || !isSame(again, plan)) throw new InboxError("conflict");
          recordReply(db, { plan: again, messageId, requestId }, now);
          admitted = true;
          return sharedKey(sendAs, again.source);
        },
      })
      .catch((error: unknown) => {
        // 正要登记时情况变了，或用户正在回复这个事项：不发。
        if (!admitted && error instanceof InboxError) return null;
        throw error;
      });
    // 同一条已经由另一个进程在回，结果也由它记。
    if (!send || !admitted) return;
    const uncertain = await database.write((db) => {
      const now = Date.now();
      if (send.status === "sent") noteReplySent(db, plan.ruleId, now);
      return stopUncertainRules(db, now);
    }, false);
    if (uncertain) this.noteStopped(accountId);
    else notifier.changed();
  }

  private noteStopped(accountId: string): void {
    this.deps.logger.warn(undefined, "inbox auto replies stopped", { account: accountId });
    this.deps.notifier.changed();
  }

  private enqueue(operation: string, task: () => Promise<void>): void {
    this.tail = this.tail
      .then(() => (this.closed ? undefined : task()))
      .catch((error: unknown) => {
        this.deps.logger.warn(undefined, "inbox background work failed", {
          operation,
          ...failureFields(error),
        });
      });
  }

  private async run<T>(operation: string, task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } catch (error) {
      throw toPublicError(error, operation, this.deps.logger);
    }
  }
}

const NO_ACCOUNTS: ReadonlySet<string> = new Set();

/** 用户没有动过规则，但账号不能再替他说话了。只是停用收取、停用插件的不算，恢复后接着用。 */
function lostAccess(account: MessagingAccount | undefined): InboxIssue | null {
  if (account && !account.signedIn) return { code: "connector", connector: { code: "signed-out" } };
  if (account && isDisabled(account)) return null;
  if (!account?.send) return { code: "connector", connector: { code: "permission-missing" } };
  return null;
}

function isSame(a: ReplyPlan, b: ReplyPlan): boolean {
  return a.ruleId === b.ruleId && a.revision === b.revision;
}

/**
 * 几台电脑登录同一个账号、都开了规则时，回同一条消息用同一个去重值，由平台合并成一条。带上本人的
 * 标识：同一个群里两个同事各自的自动回复不是同一条。平台没有给标识时只在这台电脑上相同。
 * 写成 UUID 的样子：平台限制去重值的长度。
 */
function sharedKey(account: MessagingAccount, source: ReplyPlan["source"]): string {
  const { connector, identity, accountId } = account;
  return createHash("sha256")
    .update(
      JSON.stringify([
        "auto-reply",
        connector,
        identity ?? accountId,
        source.conversationId,
        source.messageId,
      ]),
    )
    .digest("hex")
    .replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/u, "$1-$2-$3-$4-$5");
}
