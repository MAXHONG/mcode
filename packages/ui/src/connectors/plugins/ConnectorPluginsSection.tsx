import { useEffect, useId } from "react";
import type { ConnectorPluginEntry } from "@mcode/shared";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { useConnections } from "../connectionsController.js";
import { connectorIssueText } from "../connectorErrors.js";
import { WaitingText } from "../WaitingText.js";
import { useConnectorPlugins } from "./connectorPluginsStore.js";
import { PluginConnectorRow } from "./PluginConnectorRow.js";
import { sortPluginConnectors } from "./pluginConnectorView.js";
import { takePluginReviewRequest } from "./reviewRequest.js";
import { usePluginText } from "./usePluginView.js";

/** 设置 › 连接里“插件里的连接器”一节。没有要列的只占一行，告诉用户以后从哪里接进来。 */
export function ConnectorPluginsSection({
  plugins,
}: {
  /** 还没有自己卡片的。 */
  plugins: readonly ConnectorPluginEntry[];
}) {
  const { intl } = useMcodeIntl();
  const text = usePluginText();
  const { onOpenPluginStore } = useConnections();
  const { source, state } = useConnectorPlugins();
  const titleId = useId();
  useEffect(() => () => void takePluginReviewRequest(), []);
  if (!source || state.status === "unavailable") return null;
  if (state.status === "loading") {
    return (
      // 手机远控要过一会儿才知道没有这个服务，先不显示，免得闪一下又消失。
      <WaitingText className="animate-in fade-in-0 delay-500 fill-mode-backwards">
        {text("loading")}
      </WaitingText>
    );
  }
  if (state.status === "failed") {
    return (
      <PanelNotice
        tone="danger"
        role="alert"
        action={
          <Button type="button" variant="outline" onClick={() => void source.store.refresh()}>
            {intl.formatMessage({ id: "common.retry" })}
          </Button>
        }
      >
        {intl.formatMessage(
          { id: "connections.plugins.loadFailed" },
          { reason: connectorIssueText(intl, state.issue) },
        )}
      </PanelNotice>
    );
  }

  const storeButton = onOpenPluginStore ? (
    <Button type="button" variant="outline" onClick={onOpenPluginStore}>
      {text("openStore")}
    </Button>
  ) : null;
  if (plugins.length === 0) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-ui-sm text-foreground-subtle">
        <p className="min-w-40 flex-1">{text("empty")}</p>
        {storeButton}
      </div>
    );
  }
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-40 flex-1">
          <h3 id={titleId} className="text-ui-base font-medium text-foreground">
            {text("title")}
          </h3>
          <p className="mt-0.5 text-ui-sm text-foreground-subtle">{text("intro")}</p>
        </div>
        {storeButton}
      </div>
      <ul className="divide-y divide-border overflow-hidden rounded-xl border border-card-border bg-card">
        {sortPluginConnectors(plugins).map((entry) => (
          <PluginConnectorRow key={entry.id} entry={entry} />
        ))}
      </ul>
    </section>
  );
}
