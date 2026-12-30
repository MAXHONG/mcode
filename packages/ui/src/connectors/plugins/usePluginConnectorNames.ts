import { useMemo } from "react";
import type { ConnectorText } from "@mcode/shared";
import { useConnectorPlugins } from "./connectorPluginsStore.js";
import { FOREIGN_TEXT_LIMIT, foreignText } from "./foreignText.js";

/**
 * 插件 id 对应它带来的连接器的名字。市场没有写商店名称时用它，插件管理里就和“连接”页对得上。
 * 一个插件带几个连接器时没有哪一个能代表它，不在里面。
 */
export function usePluginConnectorNames(): ReadonlyMap<string, ConnectorText> {
  const { overview } = useConnectorPlugins().state;
  return useMemo(() => {
    const names = new Map<string, ConnectorText>();
    const plugins = Map.groupBy(overview ?? [], ({ pluginId }) => pluginId);
    for (const [pluginId, [connector, ...others]] of plugins) {
      if (!connector?.descriptor || others.length > 0) continue;
      const { title } = connector.descriptor;
      names.set(pluginId, {
        "zh-CN": foreignText(title["zh-CN"], FOREIGN_TEXT_LIMIT.label),
        "en-US": foreignText(title["en-US"], FOREIGN_TEXT_LIMIT.label),
      });
    }
    return names;
  }, [overview]);
}
