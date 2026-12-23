import type { CompanySitePopupPrompt } from "./contract.js";

/** 权限询问是不是公司网址的小窗口发起的；界面收到后要激活所属的标签页。 */
export function isCompanySitePopupPrompt(event: object): event is CompanySitePopupPrompt {
  return "fromCompanySitePopup" in event && event.fromCompanySitePopup === true;
}
