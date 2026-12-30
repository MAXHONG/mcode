import type { ConnectorDescriptor, ConnectorIssue, ConnectorMessagesState } from "@mcode/shared";
import { type AccountRow, currentMessagesIssue } from "./accountStore.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import { canReceive, isChosen, isGranted } from "./grants.js";
import type { MessagingAccount } from "./messages.js";

/**
 * 收消息现在怎么样。没有消息能力，或用户没有勾选过时为 null。live 表示有进程正在负责，disabled 表示
 * 连接器停用了。
 */
export function messagesStateOf(
  descriptor: ConnectorDescriptor,
  row: AccountRow,
  { live, disabled }: { live: boolean; disabled: boolean },
  now: number,
): ConnectorMessagesState | null {
  if (!descriptor.capabilities.messages || !isChosen(descriptor, row, "messages")) return null;
  // 负责的进程突然退出时，库里还停在它最后写的状态。
  const receiving = live && !disabled && row.state === "signed-in" && row.paused === 0;
  return {
    receiving: receiving ? row.messages_state : "stopped",
    checkedAt: row.messages_checked_at,
    issue: disabled ? { code: "connector-disabled" } : messagesIssueOf(descriptor, row, now),
  };
}

/** 收件箱看到的账号。退出登录的只列收过消息的：以前的内容还在本机。 */
export function messagingAccounts(
  registry: ConnectorRegistry,
  rows: readonly AccountRow[],
  /** 有进程正在负责的。 */
  live: ReadonlySet<string>,
  now: number,
): MessagingAccount[] {
  return rows.flatMap((row) => {
    if (row.state === "removed") return [];
    const descriptor = registry.descriptors.get(row.connector_id);
    if (!descriptor) return row.messages_checked_at === null ? [] : [unknownAccount(row)];
    const capability = descriptor.capabilities.messages;
    if (!capability) return [];
    const disabled = registry.isDisabled(row.connector_id);
    const state = messagesStateOf(descriptor, row, { live: live.has(row.id), disabled }, now);
    const signedIn = row.state === "signed-in";
    const using = state !== null && row.state !== "signed-out";
    const hasHistory = !signedIn && row.messages_checked_at !== null;
    if (!using && !hasHistory) return [];
    const send = isGranted(descriptor, row, "send");
    return [
      {
        ...aboutAccount(row),
        title: descriptor.title,
        receiving: state?.receiving ?? "stopped",
        issue: state?.issue ?? null,
        send: send ? capability.send : null,
        // 提问就是以本人名义发一条消息，再把回复读回来。
        agents: capability.agents && send,
      },
    ];
  });
}

/** 插件没有读出来，连它叫什么都不知道。收过消息的照样列出来：收件箱里还有它的内容和规则。 */
function unknownAccount(row: AccountRow): MessagingAccount {
  return {
    ...aboutAccount(row),
    receiving: "stopped",
    issue: { code: "connector-disabled" },
    send: null,
    agents: false,
  };
}

function aboutAccount(row: AccountRow) {
  return {
    connector: row.connector_id,
    accountId: row.id,
    identity: row.identity_digest,
    name: row.name,
    organization: row.organization,
    signedIn: row.state === "signed-in",
    paused: row.paused === 1,
    checkedAt: row.messages_checked_at,
  };
}

/**
 * 授权没有了就不再去收，要等用户补上：上次失败时记的“几点再试”不能留着，否则过了那个时间还一直写着。
 * 之前断网之类的错误也不再作数。
 */
function messagesIssueOf(
  descriptor: ConnectorDescriptor,
  row: AccountRow,
  now: number,
): ConnectorIssue | null {
  const issue = currentMessagesIssue(row, now);
  if (row.state !== "signed-in" || canReceive(descriptor, row)) return issue;
  if (issue?.code !== "permission-missing" && issue?.code !== "blocked-by-admin")
    return { code: "permission-missing" };
  const { retryAt: _notRetried, ...reason } = issue;
  return reason;
}
