import { createContext, useContext } from "react";
import type { IInboxService } from "@mcode/services";
import type { InboxAccountState, InboxOverview } from "@mcode/shared";
import type { InboxPageProps } from "./contract.js";
import type { InboxTab } from "./inboxMemory.js";

/** 收件箱各处共用的内容。概况归服务所有，这里只是最近一次读到的。 */
export interface InboxPageContext {
  service: IInboxService;
  overview: InboxOverview;
  acceptOverview(overview: InboxOverview): void;
  isDesktop: boolean;
  /** 手机远控：不能改设置、规则、会话的处理方式。 */
  remote: boolean;
  /** 指定了模型才有摘要、待办和草稿。 */
  hasModel: boolean;
  /** 产品名称；查不到时用统称，不显示内部编号。 */
  productName(connectorId: string): string;
  accountOf(accountId: string): InboxAccountState | null;
  showTab(tab: InboxTab): void;
  /** 从别的标签跳到消息里的这件事。 */
  showItem(itemId: string): void;
  chooseModel(): void;
  /** 会话页里只看这个账号读不到内容的。 */
  showUnreadable(accountId: string): void;
  onOpenLibraryDocument: InboxPageProps["onOpenLibraryDocument"];
  onUseInNewTask: InboxPageProps["onUseInNewTask"];
}

export const InboxContext = createContext<InboxPageContext | null>(null);

export function useInboxPage(): InboxPageContext {
  const context = useContext(InboxContext);
  if (!context) throw new Error("useInboxPage 必须在 InboxPage 内使用");
  return context;
}
