import type { ReactNode } from "react";

/**
 * document-workbench-ui 对外契约：公司文档助手的文档列表、会话和卡片，与摆放它们的外框之间的接口。
 * 规则见 docs/document-assistant/2026-12-23-document-assistant-spec.md 第 3 节。
 */

/**
 * 左边的文档列表。外框只负责摆放（固定一栏或抽屉）；认文档、记“最近打开”、整理和加入资料库都在组件里做。
 * 点文档只打开网页，不改变正在做的任务。
 */
export interface DocumentRailProps {
  /** 网页里要看的那一篇；没有打开网页，或读不到时为 null。 */
  pageUrl: string | null;
  onOpenDocument(url: string): void;
}

/**
 * 会话。停靠和浮动用同一个实例，外框不能因为换位置重新挂载。它自己用 useConversationPanePresentation
 * 上报状态：要用户决定时 blockingInteractionId 是卡片 id，浮窗因此自动展开。
 */
export interface DocumentAssistantPaneProps {
  /** 网页里要看的那一篇，停在登录页、还没有打开好时也要给：对话按它选，不能露出别的文档的旧对话。 */
  pageUrl: string | null;
  /** 网页停在登录页。AI 不看网页，账号连接好了就照样能问。 */
  pageSigningIn?: boolean;
  onOpenDocument(url: string): void;
  /** 沿用网页自己的“留下 / 离开”询问，停在登录页时重新打开要看的那一篇；没有打开网页时为 null。 */
  onReloadPage: (() => void) | null;
  /** 标题栏两头由外框放：前面是图标，后面是“改成浮动”“收成圆按钮”这类换位置的按钮。 */
  headerStart?: ReactNode;
  headerEnd?: ReactNode;
}

/** 资料库页面里的两栏：列表和会话。 */
export interface DocumentWorkbenchProps {
  onOpenDocument(url: string): void;
  /** 桌面版右侧面板里开着的网页。网页版的文档在旁边的小窗口里，走到哪里读不到，不传就以最后打开的那一篇为准。 */
  page?: Pick<DocumentAssistantPaneProps, "pageUrl" | "pageSigningIn" | "onReloadPage"> | null;
}

/** 从文档详情里打开一篇时记下来：网页版的文档在旁边的小窗口里，“文档助手”标签靠它知道在看哪一篇。 */
export type UseRememberOpenedDocument = () => (url: string) => void;

/** 资料库文档详情里的“AI 改过什么”；没有改过时不显示。 */
export interface DocumentAiChangesProps {
  libraryId: string;
}

/**
 * AI 改过网页正在显示的这一篇、网页还没有刷新时为 true，用来显示“刷新页面”。
 * 由外框调用后把结果传给公司网址标签页：标签页不能引用这里，否则模块互相依赖。
 */
export type UseAssistantPageChanged = (page: {
  url: string | null;
  /** 网页最近一次加载完的时间；还没有加载完时为 null。 */
  loadedAt: number | null;
}) => boolean;

/** decision：等用户决定；finished：做完或停住了。只有数量，不带标题。 */
export interface AssistantReminder {
  kind: "decision" | "finished";
  count: number;
}

/**
 * 用户不在工作台时，等决定和做完各提醒一次。外框负责判断在不在、怎么通知；同一件事只回调一次，
 * 几个窗口都开着时可能各一次。当前连接没有这个服务时什么都不做。
 */
export type UseAssistantReminders = (input: {
  workbenchOpen: boolean;
  remind(reminder: AssistantReminder): void;
}) => void;
