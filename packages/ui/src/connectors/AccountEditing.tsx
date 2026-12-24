import { FilePenLineIcon } from "lucide-react";
import type { ConnectorAccount, ConnectorDescriptor } from "@mcode/shared";
import { TID_CONNECTIONS_ACCOUNT_EDITING, testId } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelChip } from "@/panel-kit/index.js";
import { useConnections } from "./connectionsController.js";
import { featureStateOf, grantsOf, neededGrants } from "./connectorGrants.js";

/** 能不能改这个账号的文档。没有授权不算问题：第一次要改时再授权也可以。 */
export function AccountEditing({
  connector,
  account,
}: {
  connector: ConnectorDescriptor;
  account: ConnectorAccount;
}) {
  const { intl } = useMcodeIntl();
  const { show } = useConnections();
  const text = (id: string) => intl.formatMessage({ id: `connections.${id}` });
  const state = featureStateOf(account, grantsOf(connector, "edit"));
  const comments = grantsOf(connector, "comments");
  // 勾选过又缺了的，账号上面已经有带“补授权”的提示。
  const asked = neededGrants(connector, account).some((grant) => grant.feature === "edit");
  const offered = state === "missing" && !asked;
  const facts = [
    text(state === "granted" ? "editing.ready" : offered ? "editing.offer" : "editing.readOnly"),
  ];
  if (comments.length > 0) {
    const allowed = featureStateOf(account, comments) === "granted";
    facts.push(text(allowed ? "editing.comments" : "editing.noComments"));
  }

  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border px-3 py-2.5"
      data-testid={testId(TID_CONNECTIONS_ACCOUNT_EDITING, account.id)}
    >
      <div className="min-w-40 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <FilePenLineIcon className="size-4 shrink-0 text-foreground-subtle" aria-hidden="true" />
          <span className="text-ui-base text-foreground">{text("feature.edit")}</span>
          <PanelChip tone={state === "expired" ? "warning" : "neutral"}>
            {text(`grantState.${state}`)}
          </PanelChip>
        </div>
        <p className="mt-0.5 text-ui-sm text-foreground-subtle">{facts.join(" · ")}</p>
      </div>
      {offered ? (
        <Button
          type="button"
          variant="outline"
          onClick={() => show({ kind: "connect", connector, account, features: ["edit"] })}
        >
          {text("editing.authorize")}
        </Button>
      ) : null}
    </div>
  );
}
