/**
 * library-ui 对外契约：资料库主视图，以及新任务输入框里的“公司资料”开关。
 */
import type { ReactNode } from "react";
import type { LibraryDocument } from "@mcode/shared";
import type { ConnectionsLibrarySource } from "@/connectors/contract.js";

/** workbench 只在传了 LibraryPageProps.workbench 时才有。 */
export type LibraryTab = "documents" | "answers" | "rules" | "workbench";

/** 从别处打开资料库时要停在哪里；每次打开传新的 key，相同内容也会重新定位。 */
export interface LibraryNavigationTarget {
  key: string;
  tab: LibraryTab;
  conversationId?: string;
  documentId?: string;
  /** 只列出这个在线来源里需要处理的文档。 */
  attention?: ConnectionsLibrarySource;
}

export interface LibraryPageProps {
  /** 是否处于桌面端：可以读本机路径、选文件夹、打开原文件。 */
  isDesktop?: boolean;
  /** 上传的文件会存到运行 mcode 的电脑上；网页版需要在导入时说明。 */
  target?: LibraryNavigationTarget | null;
  /**
   * 网页版的公司文档助手（列表和会话两栏），传了就多一个标签页。它要用资料库的组件，资料库不能反过来
   * 引用它，所以由外框传入；下面的也一样。
   */
  workbench?: ReactNode;
  /** 文档详情里的“AI 阅读”；文档助手读不了的文档返回 null。 */
  renderRead?(document: LibraryDocument): ReactNode;
  /** 文档详情里的“AI 改过什么”。 */
  renderAiChanges?(documentId: string): ReactNode;
}

export interface LibraryComposerToggleProps {
  active: boolean;
  disabled?: boolean;
  onChange(active: boolean): void;
}

/** 输入框是否可以使用公司资料。unavailable 时不显示开关。 */
export type LibraryComposerAvailability =
  | { state: "unavailable" }
  | { state: "needs-model"; documents: number }
  | { state: "ready"; documents: number };
