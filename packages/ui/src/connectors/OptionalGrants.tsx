import type { ConnectorAccount, ConnectorDescriptor, ConnectorGrant } from "@mcode/shared";
import { TID_CONNECTIONS_OPTIONAL_GRANTS, testId } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useConnections, usePending } from "./connectionsController.js";
import { grantsOf, grantStateOf, listsSources } from "./connectorGrants.js";
import { useConnectorText, useGrantNames } from "./connectorText.js";
import { isSigningIn } from "./connectorView.js";
import { isPluginConnector } from "./plugins/pluginConnectorView.js";

/** 不授权也能同步、只是少一部分内容的几项。如实写明少了什么，不当作问题提醒。 */
export function OptionalGrants({
  connector,
  account,
}: {
  connector: ConnectorDescriptor;
  account: ConnectorAccount;
}) {
  const { intl } = useMcodeIntl();
  const text = useConnectorText();
  const names = useGrantNames(connector);
  const { overview, show, beginLogin } = useConnections();
  const [pending, track] = usePending();
  const message = (id: string, values?: Record<string, string>) =>
    intl.formatMessage({ id: `connections.${id}` }, values);
  if (isSigningIn(overview, connector.id)) return null;

  const missing = grantsOf(connector, "documents").filter(
    (grant) => !grant.required && grantStateOf(account, grant.id) === "missing",
  );
  const isPlugin = isPluginConnector(connector.id);
  const hasSources = account.sources.length > 0;
  // 少了它不知道有哪些知识库，还没选过时最要紧；其他的是某一类文档的内容，有了文档再说。插件的可选授权管什么由
  // 作者定，少了它正文多半照样能读，也一项一项照它的说明写。
  // 卡片上还留着登录结果时，那里已经写了，也有同一个按钮。
  const told = overview.logins.some(
    ({ step }) => step.kind === "succeeded" && step.accountId === account.id,
  );
  const described = told
    ? []
    : missing.filter((grant) => (isPlugin ? hasSources : listsSources(grant)));
  const contents = hasSources && !isPlugin ? missing.filter((grant) => !listsSources(grant)) : [];
  const authorize = (grants: readonly ConnectorGrant[]) =>
    track(() =>
      beginLogin(connector, {
        connectorId: connector.id,
        accountId: account.id,
        grants: grants.map(({ id }) => id),
      }),
    );

  return (
    <>
      {described.map((grant) => (
        <GrantRow
          key={grant.id}
          testId={testId(TID_CONNECTIONS_OPTIONAL_GRANTS, `${account.id}-${grant.id}`)}
          note={message("login.missingContent", {
            grant: text(grant.title),
            description: text(grant.description),
          })}
          action={message(isPlugin ? "grant.authorize" : "login.resumeGrants")}
          disabled={pending}
          onClick={() => void authorize([grant])}
        />
      ))}
      {contents.length > 0 ? (
        <GrantRow
          testId={testId(TID_CONNECTIONS_OPTIONAL_GRANTS, account.id)}
          note={message("grant.titlesOnly", { grants: names(contents.map(({ id }) => id)) })}
          action={message("grant.authorize")}
          disabled={pending}
          // 只有一项时没有什么可选的，直接去授权。
          onClick={() =>
            contents.length === 1
              ? void authorize(contents)
              : show({ kind: "connect", connector, account, features: ["documents"] })
          }
        />
      ) : null}
    </>
  );
}

function GrantRow({
  testId: id,
  note,
  action,
  disabled,
  onClick,
}: {
  testId: string;
  note: string;
  action: string;
  disabled: boolean;
  onClick(): void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2" data-testid={id}>
      <p className="min-w-40 flex-1 text-ui-sm text-foreground-subtle">{note}</p>
      <Button type="button" variant="outline" disabled={disabled} onClick={onClick}>
        {action}
      </Button>
    </div>
  );
}
