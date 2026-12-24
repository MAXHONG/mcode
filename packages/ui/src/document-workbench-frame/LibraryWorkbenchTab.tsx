import { useEffect, useRef } from "react";
import { useCompanySitePage } from "@/company-sites/index.js";
import { DocumentWorkbench } from "@/document-workbench/index.js";
import type { LibraryWorkbenchTabProps } from "./contract.js";
import { useOpenWorkbenchDocument } from "./openDocument.js";

/** 资料库页面里的“文档助手”标签：列表和会话两栏。桌面版点文档就进工作台，网页版文档开在旁边的小窗口。 */
export function LibraryWorkbenchTab({ tabId, onOpened, onShownChange }: LibraryWorkbenchTabProps) {
  const openDocument = useOpenWorkbenchDocument();
  const page = useCompanySitePage(tabId);
  const latest = useRef(onShownChange);
  latest.current = onShownChange;
  useEffect(() => {
    latest.current(true);
    return () => latest.current(false);
  }, []);
  return (
    <DocumentWorkbench
      // 面板里开着网页时就是要处理的那一篇，不能当成上次打开的那篇。
      page={
        tabId === null
          ? null
          : {
              pageUrl: page?.wantedUrl ?? null,
              pageSigningIn: page?.signingIn ?? false,
              onReloadPage: page?.reload ?? null,
            }
      }
      onOpenDocument={(url) => {
        if (openDocument(url)) onOpened();
      }}
    />
  );
}
