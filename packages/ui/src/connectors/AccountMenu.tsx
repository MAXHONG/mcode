import {
  EllipsisIcon,
  KeyRoundIcon,
  LogOutIcon,
  PauseIcon,
  PlayIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
  Undo2Icon,
} from "lucide-react";
import type { ConnectorAccount, ConnectorDescriptor } from "@mcode/shared";
import { TID_CONNECTIONS_ACCOUNT_MENU, testId } from "@mcode/shared/test-ids";
import { useCompanySitesSignOut } from "@/company-sites/index.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelIconButton } from "@/panel-kit/index.js";
import { useConnections } from "./connectionsController.js";
import { requestableGrants, usesDocuments } from "./connectorGrants.js";
import { useAccountName } from "./connectorText.js";
import { useSignsInInApp } from "./useSignsInInApp.js";

export function AccountMenu({
  connector,
  account,
}: {
  connector: ConnectorDescriptor | null;
  account: ConnectorAccount;
}) {
  const { intl } = useMcodeIntl();
  const { show, run } = useConnections();
  const confirm = useConfirmDialog();
  const signsInInApp = useSignsInInApp(connector);
  const signOutOfSites = useCompanySitesSignOut();
  const { full: name } = useAccountName()(account);
  const text = (id: string) => intl.formatMessage({ id: `connections.${id}` }, { name });
  const usable = connector !== null && account.signedIn;

  const signOut = async () => {
    let withSites = signsInInApp;
    const confirmed = await confirm({
      title: text("signOut.title"),
      description: signsInInApp
        ? `${text("signOut.description")}\n\n${text("signOut.sitesDescription")}`
        : text("signOut.description"),
      confirmLabel: text("signOut.confirm"),
      checkbox: signsInInApp
        ? {
            label: text("signOut.sites"),
            defaultChecked: true,
            onCheckedChange: (checked) => {
              withSites = checked;
            },
          }
        : undefined,
    });
    if (!confirmed) return;
    const done = await run("sign-out", (service) =>
      service.editAccount({ kind: "sign-out", accountId: account.id }),
    );
    if (done && withSites) await signOutOfSites();
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <PanelIconButton
          label={text("account.menu")}
          icon={EllipsisIcon}
          data-focus-fallback
          data-testid={testId(TID_CONNECTIONS_ACCOUNT_MENU, account.id)}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {usable ? (
          <>
            <DropdownMenuItem
              onSelect={() =>
                void run("pause", (service) =>
                  service.editAccount({
                    kind: "pause",
                    accountId: account.id,
                    paused: !account.paused,
                  }),
                )
              }
            >
              {account.paused ? <PlayIcon /> : <PauseIcon />}
              {text(account.paused ? "account.resume" : "account.pause")}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => show({ kind: "sync-settings", account })}>
              <SlidersHorizontalIcon />
              {text("settings.open")}
            </DropdownMenuItem>
            {usesDocuments(connector, account) ? (
              <DropdownMenuItem onSelect={() => show({ kind: "excluded", accountId: account.id })}>
                <Undo2Icon />
                {text("excluded.open")}
              </DropdownMenuItem>
            ) : null}
            {requestableGrants(connector, account).length > 0 ? (
              <DropdownMenuItem onSelect={() => show({ kind: "connect", connector, account })}>
                <KeyRoundIcon />
                {text("grant.open")}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
          </>
        ) : null}
        {account.signedIn ? (
          <DropdownMenuItem onSelect={() => void signOut()}>
            <LogOutIcon />
            {text("signOut.open")}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          variant="destructive"
          onSelect={() => show({ kind: "remove-account", account })}
        >
          <Trash2Icon />
          {text("removal.openAccount")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
