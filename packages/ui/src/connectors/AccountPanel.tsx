import { PlusIcon, RefreshCwIcon } from "lucide-react";
import type { ConnectorAccount, ConnectorDescriptor } from "@mcode/shared";
import {
  TID_CONNECTIONS_ACCOUNT,
  TID_CONNECTIONS_ACCOUNT_SYNC,
  TID_CONNECTIONS_ADD_SOURCE,
  testId,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelChip, type PanelTone } from "@/panel-kit/index.js";
import { AccountEditing } from "./AccountEditing.js";
import { AccountMenu } from "./AccountMenu.js";
import { AccountMessages } from "./AccountMessages.js";
import { AccountNotices } from "./AccountNotices.js";
import { useConnections, usePending } from "./connectionsController.js";
import { usesDocuments } from "./connectorGrants.js";
import { useAccountName, useConnectorFormats, type ConnectorFormats } from "./connectorText.js";
import { isHeld, isSignedOutByUser, isSigningIn } from "./connectorView.js";
import { OptionalGrants } from "./OptionalGrants.js";
import { SourceRow } from "./SourceRow.js";

/** 一个已连接的账号：状态、需要处理的事、正在同步的来源、能不能改文档、收消息的情况。 */
export function AccountPanel({
  connector,
  account,
}: {
  /** 现在不能用时为 null：只显示已有的内容，能退出和移除。 */
  connector: ConnectorDescriptor | null;
  account: ConnectorAccount;
}) {
  const { intl } = useMcodeIntl();
  const { overview, show, run } = useConnections();
  const [pending, track] = usePending();
  const formats = useConnectorFormats();
  const text = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: `connections.${id}` }, values);
  const status = accountStatus(account, connector !== null);
  const name = useAccountName()(account);
  const usable = connector !== null && account.signedIn;
  const documents = usesDocuments(connector, account);
  // 第一次登录到一半，知识库等一下就自动选好，不催着去选。
  const choosing = account.sources.length === 0 && isSigningIn(overview, account.connectorId);
  const syncBlocked = !usable || account.paused || account.syncing || pending || isHeld(account);
  const chooseSources = () => {
    if (connector) show({ kind: "sources", connector, accountId: account.id, purpose: "add" });
  };

  return (
    <section
      aria-label={name.full}
      className="flex flex-col gap-3 border-t border-border px-4 py-3"
      data-testid={testId(TID_CONNECTIONS_ACCOUNT, account.id)}
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-40 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 break-words text-ui-base font-medium text-foreground">
              {name.short}
            </span>
            {account.name && account.organization ? (
              <span className="min-w-0 break-words text-ui-sm text-foreground-subtle">
                {account.organization}
              </span>
            ) : null}
            <PanelChip tone={status.tone}>{text(status.messageId)}</PanelChip>
          </div>
          <p className="mt-0.5 text-ui-sm text-foreground-subtle">
            {accountFacts(account, text, formats).join(" · ")}
          </p>
        </div>
        <div className="flex items-center gap-1">
          {account.sources.length > 0 ? (
            <Button
              type="button"
              variant="outline"
              // 用 aria-disabled 而不是 disabled：点完就进入同步，焦点要留在原处。
              aria-disabled={syncBlocked || undefined}
              className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
              data-testid={testId(TID_CONNECTIONS_ACCOUNT_SYNC, account.id)}
              onClick={() => {
                if (syncBlocked) return;
                void track(() =>
                  run("sync", (service) => service.syncNow({ accountId: account.id })),
                );
              }}
            >
              <RefreshCwIcon
                data-icon="inline-start"
                aria-hidden="true"
                className={cn(account.syncing && "animate-spin")}
              />
              {text(account.syncing ? "sync.running" : "sync.now")}
            </Button>
          ) : null}
          <AccountMenu connector={connector} account={account} />
        </div>
      </div>

      <AccountNotices connector={connector} account={account} />

      {account.sources.length > 0 ? (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border">
          {account.sources.map((source) => (
            <SourceRow key={source.id} account={account} source={source} />
          ))}
        </ul>
      ) : null}

      {usable && documents && !choosing ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {account.sources.length === 0 ? (
            <span className="text-ui-sm text-foreground-subtle">{text("source.none")}</span>
          ) : null}
          <Button
            type="button"
            variant={account.sources.length === 0 ? "default" : "outline"}
            data-testid={testId(TID_CONNECTIONS_ADD_SOURCE, account.id)}
            onClick={chooseSources}
          >
            <PlusIcon data-icon="inline-start" aria-hidden="true" />
            {text("source.add")}
          </Button>
        </div>
      ) : null}

      {usable && documents ? <OptionalGrants connector={connector} account={account} /> : null}

      {usable && documents && connector.capabilities.documents?.editing ? (
        <AccountEditing connector={connector} account={account} />
      ) : null}

      {connector?.capabilities.messages ? (
        <AccountMessages connector={connector} account={account} />
      ) : null}
    </section>
  );
}

function accountStatus(
  account: ConnectorAccount,
  available: boolean,
): { messageId: string; tone: PanelTone } {
  if (isSignedOutByUser(account)) return { messageId: "account.ended", tone: "neutral" };
  // 原因和下一步写在卡片上面，这里不催用户重新登录：连接器恢复之前登录不了。
  if (!available)
    return {
      messageId: account.signedIn ? "account.stopped" : "account.ended",
      tone: "neutral",
    };
  if (!account.signedIn) return { messageId: "account.signedOut", tone: "warning" };
  if (account.paused) return { messageId: "account.paused", tone: "neutral" };
  if (account.syncing) return { messageId: "account.syncing", tone: "progress" };
  if (account.issue?.code === "connector-disabled")
    return { messageId: "account.stopped", tone: "warning" };
  if (account.issue) return { messageId: "account.attention", tone: "warning" };
  return { messageId: "account.connected", tone: "neutral" };
}

function accountFacts(
  account: ConnectorAccount,
  text: (id: string, values?: Record<string, string>) => string,
  formats: ConnectorFormats,
): string[] {
  const { used, budget } = account.monthlyCalls;
  const facts: string[] = [];
  // 还没有选择来源时没有东西可以同步，写出时间会被当成已经在同步。
  if (account.sources.length > 0) {
    if (account.syncedAt !== null)
      facts.push(text("sync.last", { time: formats.time(account.syncedAt) }));
    else if (account.signedIn) facts.push(text("sync.never"));
    if (account.nextSyncAt !== null && account.signedIn && !account.paused && !account.syncing)
      facts.push(text("sync.next", { time: formats.time(account.nextSyncAt) }));
  }
  facts.push(
    budget === null
      ? text("calls.used", { used: formats.count(used) })
      : text("calls.usedOf", { used: formats.count(used), budget: formats.count(budget) }),
  );
  return facts;
}
