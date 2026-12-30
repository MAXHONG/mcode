import type { ConnectorPluginEntry } from "@mcode/shared";
import { PanelNotice } from "@/panel-kit/index.js";
import { PluginActionButton } from "./PluginAction.js";
import { STATE_TONE, noteIdOf } from "./pluginConnectorView.js";
import { PluginOrigin, PluginReason } from "./PluginOrigin.js";
import { usePluginText, usePluginView } from "./usePluginView.js";

/** 卡片里插件连接器比内置的多出来的部分：谁做的、权限，停下时写清原因和下一步。 */
export function PluginCardDetails({
  entry,
  accounts,
  describedBy,
}: {
  entry: ConnectorPluginEntry;
  /** 用这个连接器登录过的账号数量。 */
  accounts: number;
  /** 卡片标题的 id。 */
  describedBy: string;
}) {
  const text = usePluginText();
  const view = usePluginView(entry);
  if (entry.state === "allowed") {
    return (
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border px-4 py-2">
        <div className="min-w-40 flex-1">
          <PluginOrigin view={view} />
        </div>
        <PluginActionButton entry={entry} describedBy={describedBy} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-2 px-4 pb-3">
      <PluginOrigin view={view} />
      <PanelNotice
        tone={STATE_TONE[entry.state]}
        action={<PluginActionButton entry={entry} describedBy={describedBy} />}
      >
        <p>{text(`note.${noteIdOf(entry, view, accounts)}`)}</p>
        <PluginReason view={view} />
      </PanelNotice>
    </div>
  );
}
