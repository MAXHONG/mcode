import type { ConnectorAccount, ConnectorDescriptor } from "@mcode/shared";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useConnections } from "./connectionsController.js";
import { documentGrantGap } from "./connectorGrants.js";
import { useConnectorText } from "./connectorText.js";

export interface GrantGap {
  /** 缺哪项授权，下一步怎么办。 */
  message: string;
  /** 缺的是可选授权：列不出来，但粘贴链接仍然能加。 */
  linkStillWorks: boolean;
  /** 打开补授权的说明；已经在等审核时再申请没有用，为 null。 */
  request: (() => void) | null;
}

/** 读来源时平台说缺授权，该告诉用户什么。授权看起来都有时为 null，只能按普通错误重试。 */
export function useGrantGap(
  connector: ConnectorDescriptor,
  account: ConnectorAccount | null,
): GrantGap | null {
  const { intl } = useMcodeIntl();
  const text = useConnectorText();
  const { show } = useConnections();
  const gap = account && documentGrantGap(connector, account);
  if (!gap) return null;
  const { grant, reviewing } = gap;
  return {
    message: intl.formatMessage(
      { id: `connections.picker.${reviewing ? "grantReviewing" : "grantMissing"}` },
      { grant: text(grant.title) },
    ),
    linkStillWorks: !grant.required,
    // 缺的可能是可选的一项，要点明是文档，打开时才会替用户勾上。
    request: reviewing
      ? null
      : () => show({ kind: "connect", connector, account, features: ["documents"] }),
  };
}
