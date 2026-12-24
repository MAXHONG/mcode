import { useCallback } from "react";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";

/** 官方说明用系统浏览器打开，不占用正在处理的网页。 */
export function useOpenGuide(): (url: string) => void {
  const platform = useOptionalPlatform();
  return useCallback(
    (url) => {
      if (/^https:\/\//iu.test(url)) platform?.openExternal(url);
    },
    [platform],
  );
}
