import { useState } from "react";
import { FilesIcon, XIcon } from "lucide-react";
import { Dialog as DialogPrimitive } from "radix-ui";
import {
  TID_ASSISTANT_RAIL_SEARCH,
  TID_WORKBENCH_LIST_DRAWER,
  TID_WORKBENCH_LIST_OPEN,
} from "@mcode/shared/test-ids";
import { useCompanySitePage } from "@/company-sites/index.js";
import { DocumentRail } from "@/document-workbench/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelIconButton } from "@/panel-kit/index.js";
import type { WorkbenchDocumentDrawerProps, WorkbenchDocumentListProps } from "./contract.js";
import { useOpenWorkbenchDocument } from "./openDocument.js";

/** 左边的文档列表。 */
export function WorkbenchDocumentList({ tabId, onOpened, onClose }: WorkbenchDocumentListProps) {
  const { intl } = useMcodeIntl();
  const page = useCompanySitePage(tabId);
  const openDocument = useOpenWorkbenchDocument();
  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border pr-1.5 pl-3">
        <FilesIcon className="size-4 shrink-0 text-foreground-subtle" aria-hidden="true" />
        <h2 className="min-w-0 flex-1 truncate text-ui-base font-medium text-foreground">
          {intl.formatMessage({ id: "documentAssistant.rail.title" })}
        </h2>
        {onClose ? (
          <PanelIconButton
            label={intl.formatMessage({ id: "common.close" })}
            icon={XIcon}
            onClick={onClose}
          />
        ) : null}
      </div>
      <div className="min-h-0 flex-1">
        <DocumentRail
          pageUrl={page?.wantedUrl ?? null}
          onOpenDocument={(url) => {
            openDocument(url);
            onOpened?.();
          }}
        />
      </div>
    </div>
  );
}

/**
 * 窄的时候列表收进抽屉。抽屉盖在标签栏下面的整块内容上：遮罩要挡住网页，否则点网页关不掉它；
 * 标签栏露在外面，窗口还能拖动。
 */
export function WorkbenchDocumentDrawer({ tabId, bodyElement }: WorkbenchDocumentDrawerProps) {
  const { intl } = useMcodeIntl();
  const [open, setOpen] = useState(false);
  const [frame, setFrame] = useState({ top: 0, bottom: 0, left: 0 });
  const changeOpen = (next: boolean) => {
    const rect = bodyElement?.getBoundingClientRect();
    if (next && rect)
      setFrame({ top: rect.top, bottom: window.innerHeight - rect.bottom, left: rect.left });
    setOpen(next);
  };
  return (
    <DialogPrimitive.Root open={open} onOpenChange={changeOpen}>
      <DialogPrimitive.Trigger asChild>
        <PanelIconButton
          label={intl.formatMessage({ id: "documentAssistant.rail.open" })}
          icon={FilesIcon}
          className="text-foreground [app-region:no-drag]"
          data-testid={TID_WORKBENCH_LIST_OPEN}
        />
      </DialogPrimitive.Trigger>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay
          className="fixed right-0 z-50 bg-black/40 duration-100 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0"
          style={frame}
        />
        <DialogPrimitive.Content
          className="fixed z-50 w-72 overflow-hidden border-r border-border bg-background shadow-lg outline-none duration-150 data-open:animate-in data-open:slide-in-from-left-4 data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0 [app-region:no-drag]"
          style={frame}
          aria-describedby={undefined}
          data-testid={TID_WORKBENCH_LIST_DRAWER}
          // 默认落在“关闭”上会弹出它的提示，第一次按 Esc 只关掉提示；打开列表多半是来找文档的。
          onOpenAutoFocus={(event) => {
            const search = event.currentTarget;
            if (!(search instanceof HTMLElement)) return;
            event.preventDefault();
            search
              .querySelector<HTMLElement>(`[data-testid="${TID_ASSISTANT_RAIL_SEARCH}"]`)
              ?.focus();
          }}
        >
          <DialogPrimitive.Title className="sr-only">
            {intl.formatMessage({ id: "documentAssistant.rail.title" })}
          </DialogPrimitive.Title>
          <WorkbenchDocumentList
            tabId={tabId}
            onOpened={() => setOpen(false)}
            onClose={() => setOpen(false)}
          />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
