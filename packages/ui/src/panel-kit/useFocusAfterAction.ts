import { useCallback, useEffect, useState } from "react";
import type { FocusOrigin } from "./contract.js";
import { captureFocusOrigin, returnFocus } from "./focusReturn.js";

/**
 * 包住一个会停用或换掉按钮的操作，例如安装、断开。等待期间按钮是禁用的，做完可能已经不在，
 * 浏览器都会丢掉焦点；做完并画好之后，把焦点放回原处，那里没有了就到旁边。
 */
export function useFocusAfterAction(): <Result>(action: () => Promise<Result>) => Promise<Result> {
  const [origin, setOrigin] = useState<FocusOrigin | null>(null);
  useEffect(() => returnFocus(origin), [origin]);
  return useCallback(async (action) => {
    const started = captureFocusOrigin();
    const result = await action();
    setOrigin(started);
    return result;
  }, []);
}
