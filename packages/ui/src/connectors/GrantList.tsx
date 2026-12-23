import { useId } from "react";
import type { ConnectorAccount, ConnectorDescriptor, ConnectorGrant } from "@mcode/shared";
import { TID_CONNECTIONS_GRANT, testId } from "@mcode/shared/test-ids";
import { Checkbox } from "@/components/ui/checkbox.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelChip } from "@/panel-kit/index.js";
import { useConnectorText } from "./connectorText.js";
import { grantStateOf } from "./connectorView.js";

/** 可以分开授权的项目。必须的不能取消；已经授权或在等审核的只显示状态。 */
export function GrantList({
  connector,
  account,
  chosen,
  disabled,
  onChange,
}: {
  connector: ConnectorDescriptor;
  account: ConnectorAccount | null;
  chosen: ReadonlySet<string>;
  disabled: boolean;
  onChange(chosen: ReadonlySet<string>): void;
}) {
  const { intl } = useMcodeIntl();
  const toggle = (grantId: string, checked: boolean) => {
    const next = new Set(chosen);
    if (checked) next.add(grantId);
    else next.delete(grantId);
    onChange(next);
  };
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-2 text-ui-base font-medium text-foreground">
        {intl.formatMessage({ id: "connections.grant.list" })}
      </legend>
      <div className="divide-y divide-border overflow-hidden rounded-xl border border-border">
        {connector.grants.map((grant) => (
          <GrantRow
            key={grant.id}
            grant={grant}
            state={account ? grantStateOf(account, grant.id) : null}
            checked={chosen.has(grant.id)}
            disabled={disabled}
            onToggle={(checked) => toggle(grant.id, checked)}
          />
        ))}
      </div>
    </fieldset>
  );
}

function GrantRow({
  grant,
  state,
  checked,
  disabled,
  onToggle,
}: {
  grant: ConnectorGrant;
  /** null 表示第一次连接，还没有状态可说。 */
  state: ReturnType<typeof grantStateOf> | null;
  checked: boolean;
  disabled: boolean;
  onToggle(checked: boolean): void;
}) {
  const { intl } = useMcodeIntl();
  const text = useConnectorText();
  const id = useId();
  const settled = state === "granted" || state === "pending-review";
  const badge = state ?? (grant.required ? "required" : "optional");
  return (
    <div className="flex items-start gap-3 px-3 py-2.5">
      <Checkbox
        id={id}
        className="mt-0.5"
        checked={settled || checked}
        disabled={disabled || settled || grant.required}
        aria-describedby={`${id}-description`}
        data-testid={testId(TID_CONNECTIONS_GRANT, grant.id)}
        onCheckedChange={(value) => onToggle(value === true)}
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <label htmlFor={id} className="min-w-0 break-words text-ui-base text-foreground">
            {text(grant.title)}
          </label>
          <PanelChip tone={state === "expired" ? "warning" : "neutral"}>
            {intl.formatMessage({ id: `connections.grantState.${badge}` })}
          </PanelChip>
        </div>
        <p id={`${id}-description`} className="mt-0.5 text-ui-sm text-foreground-subtle">
          {text(grant.description)}
        </p>
      </div>
    </div>
  );
}
