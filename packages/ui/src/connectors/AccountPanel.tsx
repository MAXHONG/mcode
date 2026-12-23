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
import { AccountMenu } from "./AccountMenu.js";
import { AccountNotices } from "./AccountNotices.js";
import { useConnections, usePending } from "./connectionsController.js";
import { useConnectorFormats, type ConnectorFormats } from "./connectorText.js";
import { SourceRow } from "./SourceRow.js";

/** 一个已连接的账号：状态、需要处理的事、正在同步的来源。 */
export function AccountPanel({
  connector,
  account,
}: {
  connector: ConnectorDescriptor | null;
  account: ConnectorAccount;
}) {
  const { intl } = useMcodeIntl();
  const { show, run } = useConnections();
  const [pending, track] = usePending();
  const formats = useConnectorFormats();
  const text = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: `connections.${id}` }, values);
  const status = accountStatus(account);
  const name = account.name ?? account.organization ?? text("account.unnamed");
  const usable = connector !== null && account.signedIn;
  const documents = connector === null || connector.capabilities.documents !== null;
  const chooseSources = () => {
    if (connector) show({ kind: "sources", connector, accountId: account.id, outcome: null });
  };

  return (
    <section
      aria-label={name}
      className="flex flex-col gap-3 border-t border-border px-4 py-3"
      data-testid={testId(TID_CONNECTIONS_ACCOUNT, account.id)}
    >
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="min-w-40 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 break-words text-ui-base font-medium text-foreground">
              {name}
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
              disabled={!usable || account.paused || account.syncing || pending}
              data-testid={testId(TID_CONNECTIONS_ACCOUNT_SYNC, account.id)}
              onClick={() =>
                void track(() =>
                  run("sync", (service) => service.syncNow({ accountId: account.id })),
                )
              }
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

      {usable && documents ? (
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
    </section>
  );
}

function accountStatus(account: ConnectorAccount): { messageId: string; tone: PanelTone } {
  if (!account.signedIn) return { messageId: "account.signedOut", tone: "warning" };
  if (account.paused) return { messageId: "account.paused", tone: "neutral" };
  if (account.syncing) return { messageId: "account.syncing", tone: "progress" };
  if (account.issue) return { messageId: "account.attention", tone: "warning" };
  return { messageId: "account.connected", tone: "neutral" };
}

function accountFacts(
  account: ConnectorAccount,
  text: (id: string, values?: Record<string, string>) => string,
  formats: ConnectorFormats,
): string[] {
  const { used, budget } = account.monthlyCalls;
  const facts = [
    account.syncedAt === null
      ? text("sync.never")
      : text("sync.last", { time: formats.time(account.syncedAt) }),
  ];
  if (account.nextSyncAt !== null && account.signedIn && !account.paused && !account.syncing) {
    facts.push(text("sync.next", { time: formats.time(account.nextSyncAt) }));
  }
  facts.push(
    budget === null
      ? text("calls.used", { used: formats.count(used) })
      : text("calls.usedOf", { used: formats.count(used), budget: formats.count(budget) }),
  );
  return facts;
}
