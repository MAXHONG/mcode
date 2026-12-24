import { MinusIcon, PictureInPicture2Icon, SparklesIcon } from "lucide-react";
import { TID_WORKBENCH_MINIMIZE, TID_WORKBENCH_UNDOCK } from "@mcode/shared/test-ids";
import { useCompanySitePage } from "@/company-sites/index.js";
import { DocumentAssistantPane } from "@/document-workbench/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelIconButton } from "@/panel-kit/index.js";
import type { WorkbenchAssistantProps } from "./contract.js";
import { useOpenWorkbenchDocument } from "./openDocument.js";

/** 会话在标签栏、圆按钮和标题前都用这个图标，一眼认得出是 AI。 */
export const WORKBENCH_ASSISTANT_ICON = SparklesIcon;

/** 会话。停靠、浮动、圆按钮和单独一个标签都是这一个实例，由 SidePaneFullViewConversationHost 摆放。 */
export function WorkbenchAssistant({
  tabId,
  placement,
  onPlacementChange,
}: WorkbenchAssistantProps) {
  const { intl } = useMcodeIntl();
  const page = useCompanySitePage(tabId);
  const openDocument = useOpenWorkbenchDocument();
  return (
    <DocumentAssistantPane
      pageUrl={page?.wantedUrl ?? null}
      pageSigningIn={page?.signingIn ?? false}
      onOpenDocument={openDocument}
      onReloadPage={page?.reload ?? null}
      headerStart={
        <SparklesIcon className="size-4 shrink-0 text-foreground-subtle" aria-hidden="true" />
      }
      // 浮动时这两个操作在浮窗自己的操作栏里。
      headerEnd={
        placement === "docked" ? (
          <>
            <PanelIconButton
              label={intl.formatMessage({ id: "sidePane.workbench.undock" })}
              icon={PictureInPicture2Icon}
              data-testid={TID_WORKBENCH_UNDOCK}
              onClick={() => onPlacementChange("collapsed")}
            />
            <PanelIconButton
              label={intl.formatMessage({ id: "sidePane.workbench.minimize" })}
              icon={MinusIcon}
              data-testid={TID_WORKBENCH_MINIMIZE}
              onClick={() => onPlacementChange("minimized")}
            />
          </>
        ) : null
      }
    />
  );
}
