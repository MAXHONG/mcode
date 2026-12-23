import type { ConnectorDescriptor } from "@mcode/shared";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import type { LoginOutcome } from "./connectionsController.js";
import { useGrantNames } from "./connectorText.js";

/** 登录成功但有话要说：少了哪些授权、平台给的说明。都没有时不显示。 */
export function LoginOutcomeText({
  connector,
  outcome,
}: {
  connector: ConnectorDescriptor;
  outcome: LoginOutcome;
}) {
  const { intl } = useMcodeIntl();
  const grantNames = useGrantNames(connector);
  return (
    <>
      {outcome.missingGrants.length > 0 ? (
        <p className="mt-1">
          {intl.formatMessage(
            { id: "connections.login.missingGrants" },
            { grants: grantNames(outcome.missingGrants) },
          )}
        </p>
      ) : null}
      {outcome.note ? <p className="mt-1 whitespace-pre-line">{outcome.note}</p> : null}
    </>
  );
}
