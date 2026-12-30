import { useCallback } from "react";
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { isServiceChannelUnavailable } from "@/panel-kit/index.js";
import { openConnectionsSettings } from "../connectorsOverviewStore.js";
import { reportConnectorFailure } from "../connectorErrors.js";
import { useConnectorText } from "../connectorText.js";
import { useConnectorPlugins } from "./connectorPluginsStore.js";
import { FOREIGN_TEXT_LIMIT, foreignText } from "./foreignText.js";
import { awaitsDecision } from "./pluginConnectorView.js";
import { requestPluginReview } from "./reviewRequest.js";

/** 打开设置 › 连接，并停在等用户决定的那一项。 */
export function openPluginConnectors(): void {
  requestPluginReview();
  openConnectionsSettings();
}

const REMINDER_MS = 10_000;

/**
 * 装好或更新插件之后调用：里面有等用户允许的连接器时提示下一步，免得以为装完就能用。
 * 没有连接器的插件、手机远控里什么都不显示。
 */
export function usePluginConnectorReminder(): (pluginIds: readonly string[]) => Promise<void> {
  const { intl } = useMcodeIntl();
  const textOf = useConnectorText();
  const { source } = useConnectorPlugins();
  return useCallback(
    async (pluginIds) => {
      if (!source) return;
      let waiting;
      try {
        const plugins = await source.service.listPlugins();
        source.store.accept(plugins);
        waiting = plugins.filter(
          (entry) => pluginIds.includes(entry.pluginId) && awaitsDecision(entry),
        );
      } catch (error) {
        if (!isServiceChannelUnavailable(error, "connector-plugins"))
          reportConnectorFailure("list-plugins", error);
        return;
      }
      if (waiting.length === 0) return;
      const names = waiting
        .map(({ descriptor, pluginName }) =>
          foreignText(descriptor ? textOf(descriptor.title) : pluginName, FOREIGN_TEXT_LIMIT.label),
        )
        .map((name) => `“${name}”`)
        .join(intl.formatMessage({ id: "common.listSeparator" }));
      const updated = waiting.some(({ state }) => state === "changed");
      toast(
        intl.formatMessage(
          { id: `connections.plugins.${updated ? "updated" : "installed"}` },
          { names },
        ),
        {
          variant: "info",
          durationMs: REMINDER_MS,
          dismissible: true,
          dismissLabel: intl.formatMessage({ id: "common.close" }),
          dedupeKey: "connector-plugins",
          actionLabel: intl.formatMessage({ id: "connections.plugins.goReview" }),
          onAction: openPluginConnectors,
        },
      );
    },
    [intl, source, textOf],
  );
}
