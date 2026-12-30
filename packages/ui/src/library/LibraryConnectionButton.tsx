import { TID_LIBRARY_DETAIL_CONNECTIONS } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { openConnectionsSettings } from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { requestPluginStoreOpen } from "@/lib/pluginStoreNavigation.js";

/** 去处理这份在线文档的连接：平时在 设置 › 连接；插件卸载以后那里没有它，要去插件市场。 */
export function LibraryConnectionButton({ uninstalled }: { uninstalled: boolean }) {
  const { intl } = useMcodeIntl();
  return (
    <Button
      type="button"
      variant="outline"
      data-testid={TID_LIBRARY_DETAIL_CONNECTIONS}
      onClick={() => (uninstalled ? requestPluginStoreOpen() : openConnectionsSettings())}
    >
      {intl.formatMessage({
        id: uninstalled ? "connections.plugins.action.store" : "library.connections.open",
      })}
    </Button>
  );
}
