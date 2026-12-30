import { useState, type ReactNode } from "react";
import type { ConnectorAccount, ConnectorDescriptor, ConnectorFeature } from "@mcode/shared";
import { TID_CONNECTIONS_LOGIN_BEGIN } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { useConnections, usePending } from "./connectionsController.js";
import { canAddFeature, initialChoice, initialGrants } from "./connectorGrants.js";
import { ConnectorIcon } from "./ConnectorIcon.js";
import { useConnectorText } from "./connectorText.js";
import { DialogScroll } from "./DialogScroll.js";
import { GrantList } from "./GrantList.js";
import { isPluginConnector } from "./plugins/pluginConnectorView.js";
import { spaceLatin } from "./spaceLatin.js";

/** 登录之前的说明卡。登录着的账号只是补齐用着的那几类时不重复说明，只列授权。 */
export function ConnectDialog({
  connector,
  account,
  features,
}: {
  connector: ConnectorDescriptor;
  /** 退出过登录的账号重新登录时，和第一次连接一样重新选。 */
  account: ConnectorAccount | null;
  /** 补授权时先勾上哪几类。 */
  features: readonly ConnectorFeature[];
}) {
  const { intl } = useMcodeIntl();
  const text = useConnectorText();
  const { close, beginLogin } = useConnections();
  const [pending, track] = usePending();
  const current = account?.signedIn ? account : null;
  const [chosen, setChosen] = useState(() => initialChoice(connector, current, features));
  const name = text(connector.title);
  const message = (id: string) =>
    spaceLatin(intl.formatMessage({ id: `connections.${id}` }, { name }));
  const choice = { connector, account: current, chosen };
  const setups = connector.grants.flatMap((grant) =>
    grant.setup && chosen.has(grant.id) ? [grant.setup] : [],
  );
  // 点“连接”就能登录的，来这里只为了改授权范围；其他的第一次看到这个连接器，先说明再选。
  const factsFirst = !current && initialGrants(connector).length === 0;

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 pr-8">
          <ConnectorIcon icon={connector.icon} />
          {message(current ? "grant.title" : "connect.title")}
        </DialogTitle>
        <DialogDescription>
          {message(
            current
              ? "grant.description"
              : factsFirst
                ? "connect.description"
                : "connect.scopeDescription",
          )}
        </DialogDescription>
      </DialogHeader>
      <DialogScroll>
        {/* 说明很长，排在前面会把“发消息”这一项挤到看不见的地方。 */}
        {factsFirst ? <ConnectorFacts connector={connector} /> : null}
        <GrantList choice={choice} disabled={pending} onChange={setChosen} />
        {factsFirst || (current && !canAddFeature(connector, current)) ? null : (
          <ConnectorFacts connector={connector} />
        )}
      </DialogScroll>
      {/* 要下载东西的，在点下去之前就看得到，不跟着说明滚走。 */}
      {setups.map((setup) => (
        <p key={setup["en-US"]} className="text-ui-sm text-foreground-subtle">
          {text(setup)}
        </p>
      ))}
      <DialogFooter className="flex-row flex-wrap items-center justify-end">
        {chosen.size === 0 ? (
          <span className="mr-auto text-ui-sm text-foreground-subtle" aria-live="polite">
            {message("grant.chooseOne")}
          </span>
        ) : null}
        <Button type="button" variant="outline" size="lg" disabled={pending} onClick={close}>
          {intl.formatMessage({ id: "common.cancel" })}
        </Button>
        <Button
          type="button"
          size="lg"
          disabled={pending || chosen.size === 0}
          data-testid={TID_CONNECTIONS_LOGIN_BEGIN}
          onClick={() =>
            void track(() =>
              beginLogin(connector, {
                connectorId: connector.id,
                accountId: account?.id ?? null,
                grants: [...chosen],
              }),
            )
          }
        >
          {message(current ? "grant.begin" : "connect.begin")}
        </Button>
      </DialogFooter>
    </>
  );
}

/** 用谁的身份、谁来批准、有什么限制和要注意的。 */
export function ConnectorFacts({ connector }: { connector: ConnectorDescriptor }) {
  const { intl } = useMcodeIntl();
  const text = useConnectorText();
  const message = (id: string) => intl.formatMessage({ id: `connections.${id}` });
  const { documents, messages } = connector.capabilities;
  return (
    <>
      {connector.verified ? null : (
        <PanelNotice tone={connector.verifiedNote ? "neutral" : "warning"}>
          {connector.verifiedNote
            ? text(connector.verifiedNote)
            : message(
                isPluginConnector(connector.id) ? "plugins.unverifiedNote" : "unverifiedNote",
              )}
        </PanelNotice>
      )}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-ui-base">
        <Fact term={message("fact.identity")}>{message(`identity.${connector.identity}`)}</Fact>
        <Fact term={message("fact.approval")}>{text(connector.approval)}</Fact>
        {documents ? (
          <Fact term={message("fact.documents")}>
            <p>{message(`listing.${documents.listing}`)}</p>
            {/* 定时检查的说明带着具体间隔，由服务写在“注意”里。 */}
            {documents.changes === "push" ? <p>{message("changes.push")}</p> : null}
            <p>{message(documents.editing ? "editing.yes" : "editing.no")}</p>
          </Fact>
        ) : null}
        {messages ? (
          <Fact term={message("fact.messages")}>
            <p>{message(`receive.${messages.receive}`)}</p>
            <p>{message(messages.send ? "send.yes" : "send.no")}</p>
          </Fact>
        ) : null}
        <Fact term={message("fact.limits")}>{text(connector.limits)}</Fact>
        {connector.notices.length > 0 ? (
          <Fact term={message("fact.notices")}>
            <ul className="flex flex-col gap-1.5">
              {connector.notices.map((notice) => (
                <li key={notice["en-US"]}>{text(notice)}</li>
              ))}
            </ul>
          </Fact>
        ) : null}
      </dl>
    </>
  );
}

function Fact({ term, children }: { term: string; children: ReactNode }) {
  return (
    <>
      <dt className="max-w-24 text-foreground-subtle">{term}</dt>
      <dd className="min-w-0 break-words text-foreground">{children}</dd>
    </>
  );
}
