import { useCompanySiteLinks } from "@/company-sites/index.js";
import { usePlatform } from "@/hooks/usePlatform.js";

/**
 * 点文档：桌面版打开右侧面板，网页版打开旁边的小窗口。必须在点击里同步调用，否则浏览器会拦截小窗口。
 * 不是公司网址时用系统浏览器打开，返回 false。
 */
export function useOpenWorkbenchDocument(): (url: string) => boolean {
  const links = useCompanySiteLinks();
  const platform = usePlatform();
  return (url) => {
    if (links?.openLink(url)) return true;
    platform.openExternal(url);
    return false;
  };
}
