import type { ReactNode } from "react";
import type { LibraryDocument } from "@mcode/shared";
import type { CompanySiteWorkbenchEntry } from "@/company-sites/contract.js";
import type {
  SidePaneFullViewController,
  SidePaneFullViewPlacement,
} from "@/side-pane-full-view/contract.js";

/**
 * document-workbench-frame 对外契约：把文档列表、公司网址标签页和文档助手会话摆成一个工作台。
 * 布局和进出规则见 docs/ui/side-pane-full-view.md“资料库里的完整视图与停靠”。
 */

/** 工作台 = 资料库主视图 + 占满窗口的公司网址面板。由 App 持有，快捷键、后退和壳层都从这里读。 */
export interface DocumentWorkbenchView {
  /** 手机远控、没有文档助手的旧版服务都不显示入口。 */
  readonly isAvailable: boolean;
  /** 桌面版才有右侧面板，可以把网页放大；网页版在资料库页面里用两栏。 */
  readonly canEnlarge: boolean;
  /** 正在放大。 */
  readonly isActive: boolean;
  readonly controller: SidePaneFullViewController;
  /** 已经在里面时不变。 */
  open(entry: CompanySiteWorkbenchEntry): void;
  /** 回到进来之前的页面。 */
  close(): void;
}

/** 右侧面板在工作台里多出来的两边。 */
export interface WorkbenchPaneLayout {
  /** 文档列表固定在左边；放不下时为 false，收进标签栏的抽屉。 */
  readonly hasList: boolean;
  readonly isDocked: boolean;
  /** 停靠占位；会话由 SidePaneFullViewConversationHost 摆上来，不挂在这里。 */
  readonly dockSlotRef: (element: HTMLDivElement | null) => void;
}

/** 当前显示的是哪个公司网址标签页；它停在哪里由 company-sites-ui 提供。 */
interface WorkbenchTabProps {
  tabId: string | null;
}

export interface WorkbenchDocumentListProps extends WorkbenchTabProps {
  /** 点开一篇以后。 */
  onOpened?: () => void;
  /** 在抽屉里才有。 */
  onClose?: () => void;
}

export interface WorkbenchDocumentDrawerProps extends WorkbenchTabProps {
  /** 标签栏下面的整块内容，抽屉和遮罩盖在它上面。 */
  bodyElement: HTMLElement | null;
}

export interface WorkbenchAssistantProps extends WorkbenchTabProps {
  /** 单独占一个标签时为 null。 */
  placement: SidePaneFullViewPlacement | null;
  onPlacementChange: (placement: SidePaneFullViewPlacement) => void;
}

export interface LibraryWorkbenchTabProps extends WorkbenchTabProps {
  /** 文档在面板或小窗口里打开以后；用系统浏览器打开的不算。 */
  onOpened: () => void;
  /** 用户看得见文档助手时，应用里不再提示。 */
  onShownChange: (shown: boolean) => void;
}

export interface LibraryReadButtonProps {
  document: Pick<LibraryDocument, "sourceUrl">;
  /** 文档在面板或小窗口里打开以后，去显示文档助手。 */
  onOpened: () => void;
}

export interface WorkbenchPaneBodyProps extends WorkbenchTabProps {
  /** 不在工作台里时为 null，两边都没有。 */
  layout: WorkbenchPaneLayout | null;
  bodyRef: (element: HTMLDivElement | null) => void;
  /** 面板内容。进出工作台、停靠和浮动来回切换都不能让它换父节点。 */
  children: ReactNode;
}
