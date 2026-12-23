import { useId, useState } from "react";
import type { ConnectorAccount } from "@mcode/shared";
import {
  TID_CONNECTIONS_SETTINGS_BUDGET,
  TID_CONNECTIONS_SETTINGS_SAVE,
  TID_CONNECTIONS_SETTINGS_SEARCH,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { Input } from "@/components/ui/input.js";
import { Switch } from "@/components/ui/switch.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useConnections, usePending } from "./connectionsController.js";
import { usesDocuments } from "./connectorGrants.js";
import { useConnectorFormats } from "./connectorText.js";
import { DialogScroll } from "./DialogScroll.js";

const MAX_BUDGET_DIGITS = 9;

/** 提问时用不用平台自己的搜索（只用消息的账号没有这一项），以及后台每月最多用多少次接口。 */
export function SyncSettingsDialog({ account }: { account: ConnectorAccount }) {
  const { intl } = useMcodeIntl();
  const { overview, close, run } = useConnections();
  const connector = overview.connectors.find((item) => item.id === account.connectorId) ?? null;
  const formats = useConnectorFormats();
  const [pending, track] = usePending();
  const id = useId();
  const [search, setSearch] = useState(account.platformSearch);
  const { used, budget } = account.monthlyCalls;
  const [calls, setCalls] = useState(budget === null ? "" : String(budget));
  const nextBudget = calls === "" ? null : Number(calls);
  const invalid = nextBudget === 0;
  const text = (key: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: `connections.settings.${key}` }, values);

  const save = async () => {
    const saved = await run("sync-settings", async (service) => {
      const accountId = account.id;
      if (search !== account.platformSearch) {
        await service.editAccount({ kind: "platform-search", accountId, enabled: search });
      }
      if (nextBudget !== budget) {
        await service.editAccount({ kind: "monthly-budget", accountId, calls: nextBudget });
      }
    });
    if (saved) close();
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-8">{text("title")}</DialogTitle>
        <DialogDescription>{text("description")}</DialogDescription>
      </DialogHeader>
      <DialogScroll>
        {usesDocuments(connector, account) ? (
          <div className="flex items-start gap-4">
            <div className="min-w-0 flex-1">
              <label htmlFor={`${id}-search`} className="text-ui-base font-medium text-foreground">
                {text("search")}
              </label>
              <p id={`${id}-search-hint`} className="mt-0.5 text-ui-sm text-foreground-subtle">
                {text("searchDescription")}
              </p>
            </div>
            <Switch
              id={`${id}-search`}
              className="mt-0.5"
              checked={search}
              disabled={pending}
              aria-describedby={`${id}-search-hint`}
              data-testid={TID_CONNECTIONS_SETTINGS_SEARCH}
              onCheckedChange={setSearch}
            />
          </div>
        ) : null}
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${id}-calls`} className="text-ui-base font-medium text-foreground">
            {text("budget")}
          </label>
          <Input
            id={`${id}-calls`}
            size="lg"
            inputMode="numeric"
            autoComplete="off"
            value={calls}
            disabled={pending}
            placeholder={text("budgetNone")}
            aria-invalid={invalid}
            aria-describedby={`${id}-calls-hint`}
            className="max-w-48 compact-web:text-mobile-input-safe"
            data-testid={TID_CONNECTIONS_SETTINGS_BUDGET}
            onChange={(event) =>
              setCalls(event.target.value.replace(/\D/gu, "").slice(0, MAX_BUDGET_DIGITS))
            }
          />
          <p
            id={`${id}-calls-hint`}
            className={
              invalid ? "text-ui-sm text-destructive" : "text-ui-sm text-foreground-subtle"
            }
          >
            {invalid
              ? text("budgetInvalid")
              : text("budgetDescription", { used: formats.count(used) })}
          </p>
        </div>
      </DialogScroll>
      <DialogFooter>
        <Button type="button" variant="outline" size="lg" disabled={pending} onClick={close}>
          {intl.formatMessage({ id: "common.cancel" })}
        </Button>
        <Button
          type="button"
          size="lg"
          disabled={pending || invalid}
          data-testid={TID_CONNECTIONS_SETTINGS_SAVE}
          onClick={() => void track(save)}
        >
          {intl.formatMessage({ id: "common.save" })}
        </Button>
      </DialogFooter>
    </>
  );
}
