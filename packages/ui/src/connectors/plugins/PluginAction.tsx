import { useEffect, useRef } from "react";
import type { ConnectorPluginEntry } from "@mcode/shared";
import { Button } from "@/components/ui/button.js";
import { requestSettingsSection } from "@/lib/settingsNavigation.js";
import { useConnections } from "../connectionsController.js";
import { awaitsDecision, canReview, isUninstalled } from "./pluginConnectorView.js";
import { takePluginReviewRequest } from "./reviewRequest.js";
import { usePluginText } from "./usePluginView.js";

/** 这一项的下一步：看说明并决定、去管理插件，或者去市场装回来。 */
export function PluginActionButton({
  entry,
  describedBy,
}: {
  entry: ConnectorPluginEntry;
  /** 几个按钮文字相同，读屏靠它分清是哪一个。 */
  describedBy: string;
}) {
  const text = usePluginText();
  const { show, onOpenPluginStore } = useConnections();
  const button = useRef<HTMLButtonElement>(null);
  const waiting = awaitsDecision(entry);
  useEffect(() => {
    if (!waiting || !takePluginReviewRequest()) return;
    button.current?.focus({ preventScroll: true });
    button.current?.scrollIntoView({ block: "center" });
  }, [waiting]);

  const reinstall = isUninstalled(entry);
  // 没有打开的工作区时去不了市场，这时不给按钮，说明文字里已经写了怎么办。
  if (reinstall && !onOpenPluginStore) return null;
  return (
    <Button
      ref={button}
      type="button"
      variant={waiting ? "default" : "outline"}
      size="lg"
      aria-describedby={describedBy}
      data-focus-fallback
      onClick={() => {
        if (canReview(entry)) show({ kind: "plugin-review", entry, replaced: false });
        else if (reinstall) onOpenPluginStore?.();
        else requestSettingsSection("plugin");
      }}
    >
      {text(`action.${actionOf(entry)}`)}
    </Button>
  );
}

function actionOf(entry: ConnectorPluginEntry): string {
  if (isUninstalled(entry)) return "store";
  if (!canReview(entry)) return "manage";
  if (entry.state === "allowed") return "view";
  return entry.state === "declined" ? "reconsider" : "review";
}
