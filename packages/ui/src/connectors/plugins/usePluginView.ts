import { useMemo } from "react";
import type { ConnectorPluginEntry } from "@mcode/shared";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { resolveMarketplaceDisplayName } from "@/settings/pluginSourceLabel.js";
import { useConnectorText } from "../connectorText.js";
import { viewPluginConnector, type PluginConnectorView } from "./pluginConnectorView.js";

export type PluginText = (id: string, values?: Record<string, string>) => string;

export function usePluginText(): PluginText {
  const { intl } = useMcodeIntl();
  return (id, values) => intl.formatMessage({ id: `connections.plugins.${id}` }, values);
}

/** 一项插件连接器可以显示的内容；默认市场用界面语言的名字，其他的用它自己的 id。 */
export function usePluginView(entry: ConnectorPluginEntry): PluginConnectorView {
  const { intl } = useMcodeIntl();
  const textOf = useConnectorText();
  return useMemo(
    () =>
      viewPluginConnector(entry, textOf, (id) =>
        resolveMarketplaceDisplayName(id, [], (messageId) => intl.formatMessage({ id: messageId })),
      ),
    [entry, intl, textOf],
  );
}
