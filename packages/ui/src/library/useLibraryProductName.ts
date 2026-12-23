import { useCallback } from "react";
import { useConnectorsSummary } from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";

/**
 * 在线文档来自哪个产品。连接器还没读到，或带来它的插件已经移除时查不到名称，
 * 写“来源平台”，不把内部 id 显示给用户。
 */
export function useLibraryProductName(): (connector: string) => string {
  const { intl } = useMcodeIntl();
  const { nameOf } = useConnectorsSummary();
  return useCallback(
    (connector) => {
      const name = nameOf(connector);
      return name === connector ? intl.formatMessage({ id: "library.source.unnamed" }) : name;
    },
    [intl, nameOf],
  );
}
