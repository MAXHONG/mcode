import { useEffect, useRef } from "react";
import type { IConnectorsService } from "@mcode/services";
import type { ConnectorsOverview } from "@mcode/shared";
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import type { ConnectorSignInProps } from "./contract.js";
import { ConnectionsContext, useConnectionsController } from "./connectionsController.js";
import { ConnectionsDialogs } from "./ConnectionsDialogs.js";
import { connectorIssueText } from "./connectorErrors.js";
import { reloginGrants } from "./connectorGrants.js";
import { useConnectorsOverview } from "./connectorsOverviewStore.js";
import { useConnectorServices } from "./useConnectorServices.js";

/** 两句话的提醒，默认的 3 秒读不完。 */
const REMINDER_MS = 8_000;

/** 在别的页面里打开同一套登录弹窗。平时什么都不显示。 */
export function ConnectorSignIn(props: ConnectorSignInProps) {
  const { intl } = useMcodeIntl();
  const { connectors } = useConnectorServices();
  const { state, refresh } = useConnectorsOverview();
  const { request } = props;
  const issue = state.status === "failed" ? state.issue : null;
  useEffect(() => {
    if (request && issue) toast(connectorIssueText(intl, issue), { variant: "warning" });
  }, [intl, issue, request]);
  if (state.status !== "ready" || !connectors) return null;
  return (
    <SignInDialogs {...props} service={connectors} overview={state.overview} refresh={refresh} />
  );
}

function SignInDialogs({
  request,
  onSucceeded,
  service,
  overview,
  refresh,
}: ConnectorSignInProps & {
  service: IConnectorsService;
  overview: ConnectorsOverview;
  refresh(): Promise<void>;
}) {
  const { intl } = useMcodeIntl();
  const controller = useConnectionsController({
    service,
    overview,
    refresh,
    onOpenLibrary: null,
    onOpenInbox: null,
  });
  const { dialog, show, close, beginLogin, connect, dismissLogin } = controller;

  const opened = useRef<ConnectorSignInProps["request"]>(null);
  useEffect(() => {
    if (!request || opened.current === request) return;
    opened.current = request;
    const { connectorId } = request;
    const connector = overview.connectors.find((item) => item.id === connectorId);
    if (!connector) return;
    const own = overview.accounts.filter((item) => item.connectorId === connectorId);
    // 没说是哪个账号时，只有一个又退出了登录的，要登录的就是它。
    const account =
      own.find((item) => item.id === request.accountId) ??
      (own.length === 1 && !own[0]!.signedIn ? own[0]! : null);
    const grants = request.grants ?? (account ? reloginGrants(connector, account) : []);
    if (!account) void connect(connector);
    // 不知道原来授权过什么：先看说明再选。
    else if (grants.length === 0) show({ kind: "connect", connector, account });
    else void beginLogin(connector, { connectorId, accountId: account.id, grants });
  }, [beginLogin, connect, overview, request, show]);

  const login =
    dialog?.kind === "login"
      ? (overview.logins.find((item) => item.id === dialog.login.id) ?? dialog.login)
      : null;
  const reported = useRef<string | null>(null);
  useEffect(() => {
    if (login?.step.kind !== "succeeded" || reported.current === login.id) return;
    reported.current = login.id;
    const { step } = login;
    onSucceeded({ accountId: step.accountId, missingGrants: step.missingGrants });
    // 是来补授权的：没有要告诉用户的就直接回到原来的地方，不停在结果上，也不转去选知识库。
    const silent = !step.issue && !step.note && !step.sources && !step.missingGrants.length;
    if (login.accountId === null || !silent) return;
    close();
    // 只是提醒，没有要他选的：停在这里会挡住已经接着做的事。
    if (step.unverified)
      toast(intl.formatMessage({ id: "connections.login.unverifiedGrant" }), {
        variant: "info",
        durationMs: REMINDER_MS,
      });
    void dismissLogin(login.id);
  }, [close, dismissLogin, intl, login, onSucceeded]);

  return (
    <ConnectionsContext.Provider value={controller}>
      <ConnectionsDialogs />
    </ConnectionsContext.Provider>
  );
}
