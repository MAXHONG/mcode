import { dialog, type BrowserWindow, type WebContents } from "electron";
import type { Locale } from "@mcode/shared";
import { pageHostname } from "./navigation.js";

const ENGLISH = {
  message: "This page has unsaved changes. Leave anyway?",
  detail: "Your changes will be lost if you leave.",
  stay: "Stay",
  leave: "Leave",
};

const TRANSLATED: Partial<Record<Locale, typeof ENGLISH>> = {
  "zh-CN": {
    message: "页面里有没保存的内容，要离开吗？",
    detail: "离开后，这些内容会丢失。",
    stay: "留下",
    leave: "离开",
  },
};

/** 不处理时，页面里有没保存的内容会让刷新、后退和点链接都没有反应。 */
export function installLeavePrompt(
  contents: WebContents,
  host: BrowserWindow,
  getLocale: () => Locale,
): void {
  contents.on("will-prevent-unload", (event) => {
    // 退出登录会先决定离开，不再问一次。
    if (event.defaultPrevented || host.isDestroyed()) return;
    const text = TRANSLATED[getLocale()] ?? ENGLISH;
    const choice = dialog.showMessageBoxSync(host, {
      type: "question",
      message: text.message,
      // 后台标签页也会问，要写明是哪个网站。
      detail: `${pageHostname(contents)}\n${text.detail}`,
      buttons: [text.stay, text.leave],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (choice === 1) event.preventDefault();
  });
}
