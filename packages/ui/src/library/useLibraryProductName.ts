import { useCallback } from "react";
import { useConnectorsSummary } from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";

/**
 * 在线文档来自哪个产品，写在句子里用。连接器还没读到时查不到名称，写“来源平台”，
 * 不把内部 id 显示给用户。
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

/** 单独写来源时用：带来它的插件已经卸载的，在名称后面写明。 */
export function useLibrarySourceLabel(): (connector: string) => string {
  const { intl } = useMcodeIntl();
  const { isUninstalled } = useConnectorsSummary();
  const productName = useLibraryProductName();
  return useCallback(
    (connector) => {
      const product = productName(connector);
      return isUninstalled(connector)
        ? intl.formatMessage({ id: "library.source.uninstalled" }, { product })
        : product;
    },
    [intl, isUninstalled, productName],
  );
}
