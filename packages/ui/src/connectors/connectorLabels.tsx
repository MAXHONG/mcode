import { useCallback } from "react";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import type { ConnectorSignInRequest } from "./contract.js";
import { ConnectorIcon } from "./ConnectorIcon.js";
import { grantStateOf } from "./connectorGrants.js";
import { useConnectorsOverview } from "./connectorsOverviewStore.js";
import { useAccountName, useConnectorText } from "./connectorText.js";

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
 * 旁边就能直接补的一项授权。账号退出了登录、已经授权或在等审核，或查不到账号和这一项时为 null，
 * 这时补这一项没有用。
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
      if (!account?.signedIn || !grant) return null;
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
