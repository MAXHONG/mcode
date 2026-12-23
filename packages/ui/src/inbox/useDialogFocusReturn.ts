import { useCallback, useRef } from "react";
import { captureFocusOrigin, returnFocus, type FocusOrigin } from "@/panel-kit/index.js";

/**
 * 收件箱的弹窗由状态打开，没有触发按钮，关掉后要自己把焦点还给打开它的控件。
 * 返回值交给 `onCloseAutoFocus`。
 */
export function useDialogFocusReturn(open: boolean): () => void {
  const wasOpen = useRef(false);
  const origin = useRef<FocusOrigin | null>(null);
  // 在渲染时记：有的弹窗里输入框带 autoFocus，等到提交之后焦点已经进了弹窗。
  if (open && !wasOpen.current) origin.current = captureFocusOrigin();
  wasOpen.current = open;
  return useCallback(() => returnFocus(origin.current), []);
}
