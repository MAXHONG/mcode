import {
  ConnectorError,
  type InboxAccountState,
  InboxError,
  type InboxIssue,
  type InboxItem,
} from "@mcode/shared";
import type {
  ConnectorMessaging,
  MessageProgress,
  MessagingAccount,
} from "#src/connectors/messages.js";
import type { InboxDb } from "./database.js";

/** 一次事务删这么多行。 */
const REMOVED_AT_ONCE = 2_000;

export function readProgress(db: InboxDb, accountId: string): MessageProgress | null {
  const row = db
    .prepare(
      `SELECT complete_until AS completeUntil, last_message_at AS lastMessageAt FROM accounts
      WHERE id = ? AND complete_until IS NOT NULL`,
    )
    .get(accountId) as MessageProgress | undefined;
  return row ?? null;
}

/**
 * 从头到尾读完整的时间只会往前；换进程时两边可能短暂重叠。记下的时间在以后，说明系统时间曾被调快
 * 又调了回来：不改正的话，停机期间的消息会被当成已经读过。
 */
export function completeRange(
  db: InboxDb,
  accountId: string,
  range: { from: number; to: number; skippedFrom: number | null; lastMessageAt?: number },
  now: number,
): { first: boolean } {
  const { from, to, skippedFrom, lastMessageAt } = range;
  const before = readProgress(db, accountId);
  // 跳过了一段：之前的最后一条不再作数，否则下一次又从那里读起。
  const known = skippedFrom === null ? before?.lastMessageAt : undefined;
  db.prepare(
    `UPDATE accounts SET updated_at = :now, last_message_at = :lastMessageAt, complete_until =
      CASE WHEN complete_until <= :now THEN MAX(complete_until, :to) ELSE :to END
    WHERE id = :accountId`,
  ).run({
    to,
    now,
    accountId,
    lastMessageAt: Math.max(known ?? 0, lastMessageAt ?? 0) || null,
  });
  // 又从更早的地方读起了，那一段就不缺了。
  db.prepare("DELETE FROM skipped_ranges WHERE account_id = ? AND from_at >= ?").run(
    accountId,
    from,
  );
  if (skippedFrom !== null)
    db.prepare(
      "INSERT OR IGNORE INTO skipped_ranges (account_id, from_at, to_at) VALUES (?, ?, ?)",
    ).run(accountId, skippedFrom, from);
  return { first: before === null };
}

/**
 * 移除账号的一批内容，返回 false 表示都删完了。排队的任务第一批就删，不再发给模型；事项先于消息，
 * 界面上不会留下空的事项。剩下的会话、规则和智能体随外键一起删。
 */
export function removeAccountBatch(db: InboxDb, accountId: string): boolean {
  for (const table of ["items", "digests"])
    db.prepare(
      `DELETE FROM jobs WHERE EXISTS (SELECT 1 FROM ${table} t
        JOIN conversations c ON c.id = t.conversation_id
        WHERE t.id = jobs.target_id AND c.account_id = ?)`,
    ).run(accountId);
  for (const table of ["items", "messages"]) {
    const removed = db
      .prepare(
        `DELETE FROM ${table} WHERE rowid IN (SELECT t.rowid FROM ${table} t
          JOIN conversations c ON c.id = t.conversation_id
          WHERE c.account_id = ? LIMIT ${REMOVED_AT_ONCE})`,
      )
      .run(accountId);
    if (removed.changes > 0) return true;
  }
  return db.prepare("DELETE FROM accounts WHERE id = ?").run(accountId).changes > 0;
}

export function toAccountState(db: InboxDb | null, account: MessagingAccount): InboxAccountState {
  const skipped = db
    ? (db
        .prepare(
          `SELECT from_at AS "from", to_at AS "to" FROM skipped_ranges
          WHERE account_id = ? ORDER BY from_at`,
        )
        .all(account.accountId) as Array<{ from: number; to: number }>)
    : [];
  const { unreadable } = db
    ? (db
        .prepare(
          `SELECT COUNT(*) AS unreadable FROM conversations
          WHERE account_id = ? AND unreadable IS NOT NULL`,
        )
        .get(account.accountId) as { unreadable: number })
    : { unreadable: 0 };
  return {
    accountId: account.accountId,
    connectorId: account.connector,
    ...(account.title ? { connectorTitle: account.title } : {}),
    name: account.name,
    organization: account.organization,
    receiving: account.receiving,
    completeUntil: (db && readProgress(db, account.accountId)?.completeUntil) ?? null,
    skipped: skipped.map(({ from, to }) => ({ from, to })),
    unreadable,
    // 退出登录之后连接器不再记收取的错误；不写明的话，界面上只剩“没在收取”，看不出要重新登录。
    issue: account.signedIn ? account.issue : { code: "signed-out" },
    paused: account.paused,
    canSend: !("unavailable" in sendingOf(account)),
    agents: account.agents,
  };
}

/**
 * 现在能不能以本人名义发送。停用了收取的账号不能发：看不到对方有没有又说了什么，
 * 确认框里的内容就不可靠。
 */
export function sendingOf(account: MessagingAccount | null): InboxItem["sending"] {
  const unavailable = (issue: InboxIssue) => ({ unavailable: issue });
  // 先看登录：退出之后各项授权也都失效了，那时要让用户重新登录，不是去补授权。
  if (account && !account.signedIn)
    return unavailable({ code: "connector", connector: { code: "signed-out" } });
  if (account && isDisabled(account))
    return unavailable({ code: "connector", connector: { code: "connector-disabled" } });
  if (!account?.send) return unavailable({ code: "send-unavailable" });
  if (account.paused) return unavailable({ code: "account-paused" });
  const identity = [account.name, account.organization].filter((part) => part !== null);
  return { identity: identity.join(" · ") || null, notice: account.send.notice };
}

/** 能不能到平台里读。停用只停定时收取，用户自己翻看更早的对话不受影响。 */
export function canRead(account: MessagingAccount | null): account is MessagingAccount {
  return account !== null && account.signedIn && !isDisabled(account);
}

/** 插件带来的连接器停用或卸载了。反复出错被停下的带着恢复时间，那时还可以由用户再试。 */
export function isDisabled({ issue }: MessagingAccount): boolean {
  return issue?.code === "connector-disabled" && issue.retryAt === undefined;
}

export async function findAccount(
  messaging: ConnectorMessaging,
  accountId: string,
): Promise<MessagingAccount | null> {
  const accounts = await messaging.accounts();
  return accounts.find((account) => account.accountId === accountId) ?? null;
}

/** 确认发送时再核对一次账号，界面上看到的可能已经过时。 */
export async function requireSending(
  messaging: ConnectorMessaging,
  accountId: string,
): Promise<MessagingAccount> {
  const account = await findAccount(messaging, accountId);
  const sending = sendingOf(account);
  if (account && !("unavailable" in sending)) return account;
  const issue = "unavailable" in sending ? sending.unavailable : null;
  if (issue?.connector) throw new ConnectorError(issue.connector.code, issue.connector);
  throw new InboxError(issue?.code ?? "send-unavailable");
}
