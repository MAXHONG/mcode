import type { ConnectorDescriptor, ConnectorIssue, ConnectorMessagesState } from "@mcode/shared";
import { type AccountRow, currentMessagesIssue } from "./accountStore.js";
import type { ConnectorDriver } from "./driver.js";
import { canReceive, isChosen, isGranted } from "./grants.js";
import type { MessagingAccount } from "./messages.js";

/** 收消息现在怎么样。没有消息能力，或用户没有勾选过时为 null。live 表示有进程正在负责。 */
export function messagesStateOf(
  descriptor: ConnectorDescriptor,
  row: AccountRow,
  live: boolean,
  now: number,
): ConnectorMessagesState | null {
  if (!descriptor.capabilities.messages || !isChosen(descriptor, row, "messages")) return null;
  // 负责的进程突然退出时，库里还停在它最后写的状态。
  const receiving = live && row.state === "signed-in" && row.paused === 0;
  return {
    receiving: receiving ? row.messages_state : "stopped",
    checkedAt: row.messages_checked_at,
    issue: messagesIssueOf(descriptor, row, now),
  };
}

/** 收件箱看到的账号。退出登录的只列收过消息的：以前的内容还在本机。 */
export function messagingAccounts(
  drivers: ReadonlyMap<string, ConnectorDriver>,
  rows: readonly AccountRow[],
  /** 有进程正在负责的。 */
  live: ReadonlySet<string>,
  now: number,
): MessagingAccount[] {
  return rows.flatMap((row) => {
    const descriptor = drivers.get(row.connector_id)?.descriptor;
    const capability = descriptor?.capabilities.messages;
    if (!descriptor || !capability || row.state === "removed") return [];
    const state = messagesStateOf(descriptor, row, live.has(row.id), now);
    const signedIn = row.state === "signed-in";
    const using = state !== null && row.state !== "signed-out";
    const hasHistory = !signedIn && row.messages_checked_at !== null;
    if (!using && !hasHistory) return [];
    const send = isGranted(descriptor, row, "send");
    return [
      {
        connector: row.connector_id,
        accountId: row.id,
        title: descriptor.title,
        identity: row.identity_digest,
        name: row.name,
        organization: row.organization,
        signedIn,
        paused: row.paused === 1,
        receiving: state?.receiving ?? "stopped",
        checkedAt: row.messages_checked_at,
        issue: state?.issue ?? null,
        send: send ? capability.send : null,
        // 提问就是以本人名义发一条消息，再把回复读回来。
        agents: capability.agents && send,
      },
    ];
  });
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
