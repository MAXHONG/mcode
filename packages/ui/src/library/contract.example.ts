/**
 * library-ui 标准调用示例：在输入框提问后，打开资料库里的这次问答。
 */
import type { LibraryNavigationTarget } from "./contract.js";

export function exampleOpenAnswer(
  openLibrary: (target: LibraryNavigationTarget) => void,
  conversationId: string,
): void {
  openLibrary({ key: `answer:${conversationId}`, tab: "answers", conversationId });
}
