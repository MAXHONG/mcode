import { isSameCompanySiteDocument } from "@mcode/shared";

const WINDOW_NAME = "mcode-company-site";
/** 钉钉登录框左边距固定，页面窄于约 840px 会被切掉。 */
const MIN_WIDTH_PX = 900;

let openerFrame: HTMLIFrameElement | null = null;
let opened: { window: Window; url: string } | null = null;

function placeBeside(): string {
  // availLeft / availTop 不在标准类型里；多屏时缺了它们会开到主屏。
  const screen = window.screen as Screen & { availLeft?: number; availTop?: number };
  const width = Math.min(
    screen.availWidth,
    Math.max(MIN_WIDTH_PX, Math.round(screen.availWidth / 2)),
  );
  const left = (screen.availLeft ?? 0) + screen.availWidth - width;
  return `popup,width=${width},height=${screen.availHeight},left=${left},top=${screen.availTop ?? 0}`;
}

/**
 * 小窗口由一个隐藏的空白框架打开，网页的 opener 只指向这个框架，换不掉 Mcode 自己的页面。
 * 不能直接把 opener 切断：切断以后浏览器不许我们换它的网址，也不许把它切到前面，就没法复用。
 */
function getOpenerWindow(): Window | null {
  if (!openerFrame?.isConnected) {
    openerFrame = document.createElement("iframe");
    openerFrame.hidden = true;
    document.body.append(openerFrame);
    opened = null;
  }
  return openerFrame.contentWindow;
}

/** 点击只对点击前就在页面里的框架生效；等点了再建框架，浏览器会拦截小窗口，所以要提前建好。 */
export function prepareCompanySiteWindow(): void {
  getOpenerWindow();
}

/** 网页版的并排小窗口。必须在点击事件里同步调用；返回 false 表示被浏览器拦截。 */
export function openCompanySiteWindow(url: string): boolean {
  const opener = getOpenerWindow();
  const alreadyShown =
    opened !== null && !opened.window.closed && isSameCompanySiteDocument(opened.url, url);
  // 不给网址时，已有的小窗口只会切到前面，不重新加载，正在编辑的内容还在。
  const target = opener?.open("", WINDOW_NAME, placeBeside());
  if (!opener || !target) return false;
  if (!alreadyShown) {
    // 用链接打开才能不把 Mcode 的地址告诉对方。
    const link = opener.document.createElement("a");
    link.href = url;
    link.target = WINDOW_NAME;
    link.referrerPolicy = "no-referrer";
    link.click();
  }
  opened = { window: target, url };
  return true;
}
