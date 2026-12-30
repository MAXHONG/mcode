import type { ReactNode } from "react";
import { PlugIcon } from "lucide-react";
import type { InboxAccountState } from "@mcode/shared";
import {
  TID_INBOX_ACCOUNT,
  TID_INBOX_ACCOUNTS_DIALOG,
  TID_INBOX_ACCOUNTS_OPEN,
  testId,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { openConnectionsSettings } from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { cn } from "@/components/lib/utils.js";
import { PanelChip, type PanelTone } from "@/panel-kit/index.js";
import { InboxDialog } from "./InboxDialog.js";
import { useInboxFormats } from "./inboxFormat.js";
import { InboxIssueText } from "./InboxIssueText.js";
import { useInboxPage } from "./inboxContext.js";
import { useInboxText } from "./inboxText.js";

/** 有没有没收到的：停了、出错，或中间缺了一段。第一次还没收完是正常的，不算。 */
export function isIncomplete(account: InboxAccountState): boolean {
  return account.issue !== null || account.receiving === "stopped" || account.skipped.length > 0;
}

/** 刚连接，第一次还在收。 */
export function isFirstReceive(account: InboxAccountState): boolean {
  return account.completeUntil === null && !isIncomplete(account);
}

const RECEIVING_TONE: Record<InboxAccountState["receiving"], PanelTone> = {
  live: "progress",
  polling: "neutral",
  stopped: "warning",
};

/** 右上角的收取情况。没收全时写出来，不能让人以为没有新消息。 */
export function InboxReceivingButton({ onClick }: { onClick: () => void }) {
  const text = useInboxText();
  const formats = useInboxFormats();
  const { overview } = useInboxPage();
  const { accounts } = overview;
  const problem = accounts.some(isIncomplete);
  // 几个账号里最早的那个，说的是“到这个时间为止都收全了”。
  const completeUntil = accounts.reduce<number | null>(
    (earliest, account) =>
      earliest === null || account.completeUntil === null
        ? null
        : Math.min(earliest, account.completeUntil),
    Number.POSITIVE_INFINITY,
  );
  const label = problem
    ? text("receiving.incomplete")
    : completeUntil !== null
      ? text("receiving.upTo", { time: formats.moment(completeUntil) })
      : text("receiving.none");
  return (
    <Button
      type="button"
      variant="ghost"
      size="lg"
      className="max-w-full text-foreground-subtle"
      data-testid={TID_INBOX_ACCOUNTS_OPEN}
      onClick={onClick}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-[7px] shrink-0 rounded-full",
          problem ? "bg-warning" : completeUntil === null ? "bg-icon-blue" : "bg-success",
        )}
      />
      <span className="min-w-0 truncate text-ui-sm">{label}</span>
    </Button>
  );
}

export function InboxAccountsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { intl } = useMcodeIntl();
  const text = useInboxText();
  const { remote } = useInboxPage();
  return (
    <InboxDialog
      open={open}
      onClose={onClose}
      title={text("receiving.title")}
      testId={TID_INBOX_ACCOUNTS_DIALOG}
      footer={
        <>
          {remote ? null : (
            <Button
              type="button"
              variant="outline"
              size="lg"
              onClick={() => {
                // 打开设置时收件箱还在后面，不关掉的话弹窗会挡住连接页。
                onClose();
                openConnectionsSettings();
              }}
            >
              <PlugIcon data-icon="inline-start" aria-hidden="true" />
              {text("receiving.manage")}
            </Button>
          )}
          <Button type="button" size="lg" onClick={onClose}>
            {intl.formatMessage({ id: "common.close" })}
          </Button>
        </>
      }
    >
      <InboxAccounts onLeave={onClose} />
    </InboxDialog>
  );
}

/** 每个账号收到哪里、缺了什么。弹窗和设置里是同一份。 */
export function InboxAccounts({ onLeave }: { onLeave?: () => void }) {
  const text = useInboxText();
  const { overview, isDesktop, remote } = useInboxPage();
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col divide-y divide-border rounded-xl border border-border bg-card">
        {overview.accounts.map((account) => (
          <li key={account.accountId} className="px-4 py-3">
            <AccountStatus account={account} onLeave={onLeave} />
          </li>
        ))}
      </ul>
      <p className="text-ui-sm text-foreground-subtle">
        {text(remote ? "receiving.remote" : isDesktop ? "receiving.desktop" : "receiving.server")}
      </p>
    </div>
  );
}

function AccountStatus({
  account,
  onLeave,
}: {
  account: InboxAccountState;
  onLeave: (() => void) | undefined;
}) {
  const text = useInboxText();
  const formats = useInboxFormats();
  const { productName, remote, showUnreadable } = useInboxPage();
  const owner = [account.organization, account.name].filter(Boolean).join(" · ");
  return (
    <div
      className="flex flex-col gap-1.5"
      data-testid={testId(TID_INBOX_ACCOUNT, account.accountId)}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-ui-base font-medium text-foreground">
          {productName(account.connectorId)}
        </span>
        {owner ? (
          <span className="min-w-0 [overflow-wrap:anywhere] text-ui-sm text-foreground-subtle">
            {owner}
          </span>
        ) : null}
        <PanelChip tone={RECEIVING_TONE[account.receiving]}>
          {text(account.paused ? "receiving.paused" : `receiving.${account.receiving}`)}
        </PanelChip>
      </div>
      <Fact>
        {account.completeUntil === null
          ? text("receiving.none")
          : text(account.skipped.length > 0 ? "receiving.withGaps" : "receiving.completeUntil", {
              time: formats.moment(account.completeUntil),
            })}
      </Fact>
      {account.issue ? (
        <p className="text-ui-sm text-destructive">
          <InboxIssueText issue={{ code: "connector", connector: account.issue }} />
        </p>
      ) : null}
      {account.issue && remote ? <Fact>{text("receiving.remoteFix")}</Fact> : null}
      {account.skipped.map((range) => (
        <Fact key={range.from}>
          {text("receiving.skipped", {
            from: formats.moment(range.from),
            to: formats.moment(range.to),
            product: productName(account.connectorId),
          })}
        </Fact>
      ))}
      {account.unreadable > 0 ? (
        <Fact>
          {text("receiving.unreadable", { count: formats.count(account.unreadable) })}
          {remote ? null : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="ml-1 text-ui-sm text-foreground underline underline-offset-2"
              onClick={() => {
                onLeave?.();
                showUnreadable(account.accountId);
              }}
            >
              {text("receiving.showUnreadable")}
            </Button>
          )}
        </Fact>
      ) : null}
      {account.paused ? (
        <Fact>{text("receiving.pausedHint")}</Fact>
      ) : account.canSend ||
        account.issue?.code === "signed-out" ||
        account.issue?.code === "connector-disabled" ? null : (
        <Fact>{text("receiving.cannotSend")}</Fact>
      )}
    </div>
  );
}

function Fact({ children }: { children: ReactNode }) {
  return <p className="text-ui-sm leading-5 text-foreground-subtle">{children}</p>;
}
