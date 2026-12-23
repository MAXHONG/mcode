import { useEffect, useRef } from "react";
import { isCompanySitePopupPrompt, type IPlatformService } from "@mcode/shared";
import { useEmbeddedBrowserPermissionStore } from "@/store/embeddedBrowserPermissionStore.js";

/**
 * 小窗口（如弹窗登录）的权限询问只能显示在它所属的标签页上。
 * 标签页不在前台时没有组件接收询问，所以这里自己收下，再让标签页显示出来。
 */
export function usePopupPermissionPrompts({
  platform,
  guestWebContentsId,
  onReveal,
}: {
  platform: IPlatformService;
  guestWebContentsId: number | undefined;
  onReveal: () => void;
}): void {
  const receivePrompt = useEmbeddedBrowserPermissionStore((state) => state.receivePrompt);
  const onRevealRef = useRef(onReveal);
  onRevealRef.current = onReveal;

  useEffect(
    () =>
      platform.onEmbeddedBrowserPermissionPrompt?.((event) => {
        if (!isCompanySitePopupPrompt(event) || event.guestWebContentsId !== guestWebContentsId) {
          return;
        }
        receivePrompt(event);
        onRevealRef.current();
      }),
    [guestWebContentsId, platform, receivePrompt],
  );
}
