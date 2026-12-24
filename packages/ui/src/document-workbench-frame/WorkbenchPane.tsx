import type { ComponentProps } from "react";
import { CompanySiteView, useCompanySitePage } from "@/company-sites/index.js";
import { useAssistantPageChanged } from "@/document-workbench/index.js";
import { useOptionalBaseWorkspaceServices } from "@/hooks/useWorkspaceServices.js";
import type { WorkbenchPaneBodyProps } from "./contract.js";
import { WorkbenchDocumentList } from "./WorkbenchDocumentList.js";

/**
 * 右侧面板标签栏下面的内容。横向这一层一直都在，进出工作台只增减两边：webview 换了父节点就会重新加载，
 * 网页里没保存的内容会丢。
 */
export function WorkbenchPaneBody({ layout, tabId, bodyRef, children }: WorkbenchPaneBodyProps) {
  return (
    <div ref={bodyRef} className="flex min-h-0 flex-1">
      {layout?.hasList ? (
        <aside className="w-56 shrink-0 border-r border-border">
          <WorkbenchDocumentList tabId={tabId} />
        </aside>
      ) : null}
      {children}
      {layout?.isDocked ? (
        // 先让网页留够 840：再窄的话，网页里的登录框会被切掉。
        <div
          ref={layout.dockSlotRef}
          className="w-[clamp(20rem,calc(100%-840px),22.5rem)] shrink-0"
          aria-hidden="true"
        />
      ) : null}
    </div>
  );
}

/** 右侧面板里的一个公司网址：文档助手能不能读，AI 改过正在显示的这一篇时请用户刷新。 */
export function WorkbenchCompanySite(
  props: Omit<ComponentProps<typeof CompanySiteView>, "hasAssistant" | "changedByAi">,
) {
  const hasAssistant = Boolean(useOptionalBaseWorkspaceServices()?.documentAssistantService);
  const page = useCompanySitePage(props.tab.id);
  // 每次认网页都可能要问平台，看不见的标签页等切过去再问。
  const changedByAi = useAssistantPageChanged({
    url: props.isVisible ? (page?.url ?? null) : null,
    loadedAt: page?.loadedAt ?? null,
  });
  return <CompanySiteView {...props} hasAssistant={hasAssistant} changedByAi={changedByAi} />;
}
