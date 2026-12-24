import { useEffect, useRef, useState } from "react";
import { ArrowLeftIcon, FilesIcon } from "lucide-react";
import { cn } from "@/components/lib/utils.js";
import { PanelIconButton } from "@/panel-kit/index.js";
import { AssistantPaneView } from "./AssistantPaneView.js";
import type { DocumentWorkbenchProps } from "./contract.js";
import { DocumentRail } from "./DocumentRail.js";
import { useWorkbenchServices } from "./useWorkbenchServices.js";
import { useWorkbenchMemory } from "./workbenchMemory.js";
import { useWorkbenchText } from "./workbenchText.js";

/** 没有传 page 时（网页版）：文档开在旁边的小窗口里，走到哪里读不到，所以以最后打开的那一篇为准。 */
export function DocumentWorkbench({ onOpenDocument, page = null }: DocumentWorkbenchProps) {
  const { text } = useWorkbenchText();
  const { assistant } = useWorkbenchServices();
  const [openedUrl, setOpenedUrl] = useWorkbenchMemory("openedUrl", null);
  const pageUrl = page ? page.pageUrl : openedUrl;
  /** 只在放不下两栏时有用：先看列表，选了一篇就回到会话。 */
  const [listOpen, setListOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const switched = useRef(false);
  // 点过的按钮跟着那一栏一起藏起来了，键盘焦点要去换上来的那一栏。
  useEffect(() => {
    if (!switched.current) return;
    root.current
      ?.querySelector<HTMLElement>(listOpen ? "[data-list-back]" : "[data-list-open]")
      ?.focus({ preventScroll: true });
  }, [listOpen]);
  if (!assistant) return null;
  const showList = (shown: boolean) => {
    switched.current = shown !== listOpen;
    setListOpen(shown);
  };
  const open = (url: string) => {
    setOpenedUrl(url);
    showList(false);
    onOpenDocument(url);
  };
  return (
    <div ref={root} className="@container/workbench flex min-h-0 min-w-0 flex-1">
      <aside
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col @2xl/workbench:w-64 @2xl/workbench:flex-none @2xl/workbench:border-r @2xl/workbench:border-border",
          !listOpen && "@max-2xl/workbench:hidden",
        )}
      >
        <div className="flex h-12 shrink-0 items-center gap-1 border-b border-border px-1.5 @2xl/workbench:hidden">
          <PanelIconButton
            label={text("rail.back")}
            icon={ArrowLeftIcon}
            data-list-back=""
            onClick={() => showList(false)}
          />
          <h2 className="min-w-0 truncate text-ui-base font-medium text-foreground">
            {text("rail.title")}
          </h2>
        </div>
        <div className="min-h-0 flex-1">
          <DocumentRail pageUrl={pageUrl} onOpenDocument={open} />
        </div>
      </aside>
      <div className={cn("min-h-0 min-w-0 flex-1", listOpen && "@max-2xl/workbench:hidden")}>
        <AssistantPaneView
          pageUrl={pageUrl}
          pageSigningIn={page?.pageSigningIn}
          onOpenDocument={open}
          onReloadPage={page?.onReloadPage ?? null}
          headerStart={
            <PanelIconButton
              label={text("rail.open")}
              icon={FilesIcon}
              className="-ml-1.5 @2xl/workbench:hidden"
              data-list-open=""
              onClick={() => showList(true)}
            />
          }
        />
      </div>
    </div>
  );
}
