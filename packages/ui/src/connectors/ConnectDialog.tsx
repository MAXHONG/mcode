import { useState, type ReactNode } from "react";
import type { ConnectorAccount, ConnectorDescriptor } from "@mcode/shared";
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
import { ConnectorIcon } from "./ConnectorIcon.js";
import { useConnectorText } from "./connectorText.js";
import { requestableGrants } from "./connectorView.js";
import { DialogScroll } from "./DialogScroll.js";
import { GrantList } from "./GrantList.js";

/** 登录之前的说明卡。已有账号补授权时不重复说明，只列授权。 */
export function ConnectDialog({
  connector,
  account,
}: {
  connector: ConnectorDescriptor;
  account: ConnectorAccount | null;
}) {
  const { intl } = useMcodeIntl();
  const text = useConnectorText();
  const { close, beginLogin } = useConnections();
  const [pending, track] = usePending();
  const requestable = account ? requestableGrants(connector, account) : connector.grants;
  // 只同步文档时不申请消息和发送权限，这两类要用户自己勾。
  const [chosen, setChosen] = useState<ReadonlySet<string>>(
    () =>
      new Set(
        requestable
          .filter((grant) => grant.required || grant.feature === "documents")
          .map((grant) => grant.id),
      ),
  );
  const name = text(connector.title);
  const message = (id: string) => intl.formatMessage({ id: `connections.${id}` }, { name });

  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2 pr-8">
          <ConnectorIcon icon={connector.icon} />
          {message(account ? "grant.title" : "connect.title")}
        </DialogTitle>
        <DialogDescription>
          {message(account ? "grant.description" : "connect.description")}
        </DialogDescription>
      </DialogHeader>
      <DialogScroll>
        {account ? null : <ConnectorFacts connector={connector} />}
        {requestable.length > 0 ? (
          <GrantList
            connector={connector}
            account={account}
            chosen={chosen}
            disabled={pending}
            onChange={setChosen}
          />
        ) : null}
      </DialogScroll>
      <DialogFooter>
        <Button type="button" variant="outline" size="lg" disabled={pending} onClick={close}>
          {intl.formatMessage({ id: "common.cancel" })}
        </Button>
        <Button
          type="button"
          size="lg"
          disabled={pending || (account !== null && chosen.size === 0)}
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
          {message(account ? "grant.begin" : "connect.begin")}
        </Button>
      </DialogFooter>
    </>
  );
}

function ConnectorFacts({ connector }: { connector: ConnectorDescriptor }) {
  const { intl } = useMcodeIntl();
  const text = useConnectorText();
  const message = (id: string) => intl.formatMessage({ id: `connections.${id}` });
  const { documents, messages } = connector.capabilities;
  return (
    <>
      {connector.verified ? null : (
        <PanelNotice tone="warning">{message("unverifiedNote")}</PanelNotice>
      )}
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-ui-base">
        <Fact term={message("fact.identity")}>{message(`identity.${connector.identity}`)}</Fact>
        <Fact term={message("fact.approval")}>{text(connector.approval)}</Fact>
        {documents ? (
          <Fact term={message("fact.documents")}>
            <p>{message(`listing.${documents.listing}`)}</p>
            {/* 定时检查的说明带着具体间隔，由服务写在“注意”里。 */}
            {documents.changes === "push" ? <p>{message("changes.push")}</p> : null}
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
