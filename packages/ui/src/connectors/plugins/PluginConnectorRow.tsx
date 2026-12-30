import { useId } from "react";
import type { ConnectorPluginEntry } from "@mcode/shared";
import { PanelChip } from "@/panel-kit/index.js";
import { ConnectorIcon } from "../ConnectorIcon.js";
import { PluginActionButton } from "./PluginAction.js";
import { STATE_TONE, noteIdOf } from "./pluginConnectorView.js";
import { PluginOrigin, PluginReason } from "./PluginOrigin.js";
import { usePluginText, usePluginView } from "./usePluginView.js";

/** 还没有自己卡片的一项：等用户决定的、没有允许的、用不了的。 */
export function PluginConnectorRow({ entry }: { entry: ConnectorPluginEntry }) {
  const text = usePluginText();
  const view = usePluginView(entry);
  const nameId = useId();
  return (
    <li
      data-connector-id={entry.id}
      className="flex flex-wrap items-start gap-x-4 gap-y-3 px-4 py-3"
    >
      <ConnectorIcon icon="generic" className="size-8" />
      <div className="min-w-56 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h4 id={nameId} className="min-w-0 text-ui-base font-medium wrap-anywhere">
            <bdi>{view.name}</bdi>
          </h4>
          <PanelChip tone={STATE_TONE[entry.state]}>{text(`state.${entry.state}`)}</PanelChip>
        </div>
        <div className="mt-0.5">
          <PluginOrigin view={view} />
        </div>
        <p className="mt-1.5 text-ui-sm text-foreground">
          {text(`note.${noteIdOf(entry, view, 0)}`)}
        </p>
        <PluginReason view={view} />
      </div>
      <PluginActionButton entry={entry} describedBy={nameId} />
    </li>
  );
}
