import { createContext, useCallback, useContext, useRef } from "react";
import type { CompanySiteLinks } from "./contract.js";

/** 单独一个入口文件：消息里的链接只需要它，不能把标签页和设置一起带进来。 */
export const CompanySiteLinksContext = createContext<CompanySiteLinks | null>(null);

/** 分享页没有打开入口，是 null；手机远控有入口，但管理不了保存的网址。 */
export function useCompanySiteLinks(): CompanySiteLinks | null {
  return useContext(CompanySiteLinksContext);
}

/**
 * 用户点的链接先看是不是公司网址，不是再用 openUrl 打开。
 * 返回的函数始终是同一个：文档预览把它放在渲染依赖里，变了就要整份重新渲染。
 */
export function useOpenClickedLink(
  openUrl: ((url: string) => void) | undefined,
): (url: string) => void {
  const links = useCompanySiteLinks();
  const latestRef = useRef({ links, openUrl });
  latestRef.current = { links, openUrl };
  return useCallback((url) => {
    if (latestRef.current.links?.openLink(url)) return;
    latestRef.current.openUrl?.(url);
  }, []);
}
