import type { WebContents } from "electron";
import { isCompanySiteContents, loggableContentsUrl } from "./index.js";

/** 示例：新增会读取页面内容的功能时，先排除公司网址；写日志时不直接用 getURL()。 */
export function describeReadablePage(contents: WebContents): { id: number; url?: string } | null {
  if (isCompanySiteContents(contents)) return null;
  const url = loggableContentsUrl(contents);
  return { id: contents.id, ...(url ? { url } : {}) };
}
