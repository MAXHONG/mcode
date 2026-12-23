import type { InboxEntry } from "./contract.js";

/** 示例：手机上收件箱不再可用时，主视图要回到对话。 */
export function shouldLeaveInbox(entry: InboxEntry): boolean {
  return entry.state === "hidden";
}
