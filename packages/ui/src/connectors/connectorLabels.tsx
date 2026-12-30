import { useCallback } from "react";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import type { ConnectorSignInRequest } from "./contract.js";
import { ConnectorIcon } from "./ConnectorIcon.js";
import { grantStateOf } from "./connectorGrants.js";
import { useConnectorsOverview } from "./connectorsOverviewStore.js";
import { useAccountName, useConnectorText } from "./connectorText.js";
import { isAvailable, isLoginOngoing } from "./connectorView.js";

/** 账号 id 换成姓名；还没读到，或账号已经移除时为 null。 */
export function useConnectorAccountName(): (
  accountId: string,
) => { short: string; full: string } | null {
  const { state } = useConnectorsOverview();
  const nameOf = useAccountName();
  const accounts = state.overview?.accounts;
  return useCallback(
    (accountId) => {
      const account = accounts?.find((item) => item.id === accountId);
      return account ? nameOf(account) : null;
    },
    [accounts, nameOf],
  );
}

/** 几项授权的名称连成一句；一个都不认识时为 null。 */
export function useConnectorGrantNames(): (
  connectorId: string,
  grantIds: readonly string[],
) => string | null {
  const { intl } = useMcodeIntl();
  const { state } = useConnectorsOverview();
  const text = useConnectorText();
  const connectors = state.overview?.connectors;
  return useCallback(
    (connectorId, grantIds) => {
      const connector = connectors?.find((item) => item.id === connectorId);
      const names = (connector?.grants ?? [])
        .filter((grant) => grantIds.includes(grant.id))
        .map((grant) => text(grant.title));
      return names.length > 0
        ? names.join(intl.formatMessage({ id: "common.listSeparator" }))
        : null;
    },
    [connectors, intl, text],
  );
}

/**
 * 旁边就能直接补的一项授权。账号退出了登录、已经授权或在等审核，查不到账号和这一项，或带来连接器的插件
 * 没在运行时为 null，这时补这一项没有用。
 */
export function useGrantRequest(): (
  connectorId: string,
  accountId: string | null,
  grantId: string | undefined,
) => { name: string; request: ConnectorSignInRequest } | null {
  const { state } = useConnectorsOverview();
  const text = useConnectorText();
  const overview = state.overview;
  return useCallback(
    (connectorId, accountId, grantId) => {
      const account = overview?.accounts.find((item) => item.id === accountId);
      const grant = overview?.connectors
        .find((item) => item.id === connectorId)
        ?.grants.find((item) => item.id === grantId);
      if (!overview || !account?.signedIn || !grant || !isAvailable(overview, connectorId))
        return null;
      const state = grantStateOf(account, grant.id);
      if (state === "granted" || state === "pending-review") return null;
      return {
        name: text(grant.title),
        request: { connectorId, accountId: account.id, grants: [grant.id] },
      };
    },
    [overview, text],
  );
}

/** 读不到原文的原因：插件卸载了；连接器没有运行；账号退出了登录，或已经移除。 */
export type SourceTrouble = "uninstalled" | "stopped" | "signed-out";

/** 这个账号里的文档现在为什么读不到原文；能读，或连接的概况还没读到时为 null。 */
export function useSourceTrouble(): (
  connectorId: string,
  accountId: string,
) => SourceTrouble | null {
  const { state } = useConnectorsOverview();
  const overview = state.overview;
  return useCallback(
    (connectorId, accountId) => {
      if (!overview) return null;
      if (overview.former?.some(({ id, installed }) => id === connectorId && !installed))
        return "uninstalled";
      const account = overview.accounts.find(({ id }) => id === accountId);
      if (!isAvailable(overview, connectorId) || account?.issue?.code === "connector-disabled")
        return "stopped";
      return account?.signedIn ? null : "signed-out";
    },
    [overview],
  );
}

/** 是不是已经登录、这几项都授权好了。用户可能关掉登录窗口、在浏览器里才点完，也可能去设置里补的。 */
export function useHasGrants(): (request: ConnectorSignInRequest) => boolean {
  const { state } = useConnectorsOverview();
  const accounts = state.overview?.accounts;
  return useCallback(
    ({ accountId, grants }) => {
      const account = accounts?.find((item) => item.id === accountId);
      if (!account?.signedIn) return false;
      // null 是重新登录：读写时发现登录失效，账号就会记成已退出，所以登录着就是登录好了。
      if (grants === null) return true;
      return grants.length > 0 && grants.every((id) => grantStateOf(account, id) === "granted");
    },
    [accounts],
  );
}

/** 这个账号的登录还没有走完。每同意一项就存一次，第一项存好时账号已经登录着，后面几项还没有轮到。 */
export function useIsLoggingIn(): (accountId: string | null) => boolean {
  const { state } = useConnectorsOverview();
  const logins = state.overview?.logins;
  return useCallback(
    (accountId) =>
      accountId !== null &&
      (logins?.some((login) => login.accountId === accountId && isLoginOngoing(login)) ?? false),
    [logins],
  );
}

/** 产品图标，只作装饰；要让人知道是哪个产品时，旁边另写名称。 */
export function ConnectorMark({
  connectorId,
  className,
}: {
  connectorId: string;
  className?: string;
}) {
  const { state } = useConnectorsOverview();
  const connector = state.overview?.connectors.find((item) => item.id === connectorId);
  return <ConnectorIcon icon={connector?.icon ?? "generic"} className={className} />;
}
