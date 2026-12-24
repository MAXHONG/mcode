import { useId, type ReactNode } from "react";
import type { ConnectorFeature, ConnectorGrant, ConnectorGrantState } from "@mcode/shared";
import {
  TID_CONNECTIONS_GRANT,
  TID_CONNECTIONS_GRANT_FEATURE,
  testId,
} from "@mcode/shared/test-ids";
import { Checkbox } from "@/components/ui/checkbox.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelChip } from "@/panel-kit/index.js";
import {
  featureStateOf,
  grantsOf,
  grantStateOf,
  isActive,
  withGrants,
  withoutGrants,
  type GrantChoice,
} from "./connectorGrants.js";
import { useConnectorText } from "./connectorText.js";

type GrantState = ConnectorGrantState["state"];

/** 一类功能的授权。已经在用的不能在这里取消，只能加上还没有的；取消要退出登录。 */
export function GrantFeature({
  feature,
  choice,
  disabled,
  onChange,
}: {
  feature: ConnectorFeature;
  choice: GrantChoice;
  disabled: boolean;
  onChange(chosen: ReadonlySet<string>): void;
}) {
  const { intl } = useMcodeIntl();
  const id = useId();
  const { connector, account, chosen } = choice;
  const grants = grantsOf(connector, feature);
  const active = grants.filter((grant) => isActive(choice, grant));
  const inUse = active.some((grant) => !chosen.has(grant.id));
  const state = account ? featureStateOf(account, grants) : null;

  return (
    <div className="px-3 py-2.5">
      <div className="flex items-start gap-3">
        <Checkbox
          id={id}
          className="mt-0.5"
          checked={active.length === grants.length ? true : active.length > 0 && "indeterminate"}
          disabled={disabled || inUse}
          aria-describedby={`${id}-description`}
          data-testid={testId(TID_CONNECTIONS_GRANT_FEATURE, feature)}
          onCheckedChange={(checked) =>
            onChange(checked ? withGrants(choice, grants) : withoutGrants(choice, grants))
          }
        />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <label htmlFor={id} className="text-ui-base font-medium text-foreground">
              {intl.formatMessage({ id: `connections.feature.${feature}` })}
            </label>
            {state ? <GrantStateChip state={state} /> : null}
          </div>
          <div id={`${id}-description`} className="mt-0.5 text-ui-sm text-foreground-subtle">
            <FeatureDescription feature={feature} choice={choice} />
          </div>
        </div>
      </div>
      {grants.length > 1 ? (
        <div className="mt-2 ml-7 flex flex-col gap-2 border-t border-border pt-2.5">
          {grants.map((grant) => (
            <GrantRow
              key={grant.id}
              grant={grant}
              state={account ? grantStateOf(account, grant.id) : null}
              checked={isActive(choice, grant)}
              // 组里还有别的勾着时，必须的不能单独取消。
              locked={
                chosen.has(grant.id)
                  ? grant.required && grants.some((item) => item !== grant && chosen.has(item.id))
                  : isActive(choice, grant)
              }
              disabled={disabled}
              onToggle={(on) =>
                onChange(on ? withGrants(choice, [grant]) : withoutGrants(choice, [grant]))
              }
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** 只有一项的组不再列出这一项，它的说明写在组里。 */
function FeatureDescription({
  feature,
  choice: { connector, account },
}: {
  feature: ConnectorFeature;
  choice: GrantChoice;
}) {
  const { intl } = useMcodeIntl();
  const text = useConnectorText();
  const message = (id: string) => intl.formatMessage({ id: `connections.feature.${id}` });
  const [only, ...others] = grantsOf(connector, feature);
  const own = only && others.length === 0 ? text(only.description) : null;

  if (feature === "documents") return own ?? message("documentsDescription");
  if (feature !== "messages") {
    const notice = feature === "send" ? connector.capabilities.messages?.send?.notice : undefined;
    return (
      <div className="flex flex-col gap-1">
        {own ? <p>{own}</p> : null}
        <p>{message(`${feature}Description`)}</p>
        {notice ? <p>{text(notice)}</p> : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      {own ? <p>{own}</p> : null}
      <dl className="flex flex-col gap-1">
        <Detail term={message("reads")}>{message("readsDescription")}</Detail>
        <Detail term={message("stored")}>{message("storedDescription")}</Detail>
        <Detail term={message("approval")}>{text(connector.approval)}</Detail>
      </dl>
      {account ? null : <p>{message("messagesLater")}</p>}
    </div>
  );
}

function Detail({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div>
      <dt className="inline text-foreground">{term}</dt>
      <dd className="inline">{children}</dd>
    </div>
  );
}

function GrantRow({
  grant,
  state,
  checked,
  locked,
  disabled,
  onToggle,
}: {
  grant: ConnectorGrant;
  /** null 表示第一次连接，还没有状态可说。 */
  state: GrantState | null;
  checked: boolean;
  locked: boolean;
  disabled: boolean;
  onToggle(on: boolean): void;
}) {
  const text = useConnectorText();
  const id = useId();
  return (
    <div className="flex items-start gap-3">
      <Checkbox
        id={id}
        className="mt-0.5"
        checked={checked}
        disabled={disabled || locked}
        aria-describedby={`${id}-description`}
        data-testid={testId(TID_CONNECTIONS_GRANT, grant.id)}
        onCheckedChange={(value) => onToggle(value === true)}
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <label htmlFor={id} className="min-w-0 break-words text-ui-base text-foreground">
            {text(grant.title)}
          </label>
          <GrantStateChip state={state ?? (grant.required ? "required" : "optional")} />
        </div>
        <p id={`${id}-description`} className="mt-0.5 text-ui-sm text-foreground-subtle">
          {text(grant.description)}
        </p>
      </div>
    </div>
  );
}

function GrantStateChip({ state }: { state: GrantState | "required" | "optional" }) {
  const { intl } = useMcodeIntl();
  return (
    <PanelChip tone={state === "expired" ? "warning" : "neutral"}>
      {intl.formatMessage({ id: `connections.grantState.${state}` })}
    </PanelChip>
  );
}
