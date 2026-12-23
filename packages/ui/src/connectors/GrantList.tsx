import type { ConnectorFeature } from "@mcode/shared";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { GRANT_FEATURES, grantsOf, type GrantChoice } from "./connectorGrants.js";
import { GrantFeature } from "./GrantFeature.js";

/** 可以分开授权的项目，按文档、收消息、发消息分组。 */
export function GrantList({
  choice,
  disabled,
  onChange,
}: {
  choice: GrantChoice;
  disabled: boolean;
  onChange(chosen: ReadonlySet<string>): void;
}) {
  const { intl } = useMcodeIntl();
  const offered = (feature: ConnectorFeature) => grantsOf(choice.connector, feature).length > 0;
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="mb-2 text-ui-base font-medium text-foreground">
        {intl.formatMessage({ id: "connections.grant.list" })}
      </legend>
      <div className="divide-y divide-border overflow-hidden rounded-xl border border-border">
        {GRANT_FEATURES.filter(offered).map((feature) => (
          <GrantFeature
            key={feature}
            feature={feature}
            choice={choice}
            disabled={disabled}
            onChange={onChange}
          />
        ))}
      </div>
    </fieldset>
  );
}
