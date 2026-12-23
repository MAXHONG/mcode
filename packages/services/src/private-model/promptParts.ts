import { randomUUID } from "node:crypto";
import type { McodeWorkspaceModelMessage } from "@mcode/shared";

/** 不可信内容放在标记之间。标记带随机编号，内容里写的假结尾不能提前结束它。 */
export function quoteData(text: string, label = "资料"): string {
  const id = randomUUID().slice(0, 8);
  return `<${label} ${id}>\n${text}\n</${label} ${id}>`;
}

/** 只要 JSON 时写在系统消息最后。 */
export function outputRule(example: string): string {
  return `只输出一个 JSON 对象，不要解释，不要代码围栏；文字里有英文双引号时写成 \\"。格式：\n${example}`;
}

/** 输出不能用时重试一次，说明问题但不带回上次的输出。 */
export function withRetryNote(
  original: readonly McodeWorkspaceModelMessage[],
  reason: string,
): McodeWorkspaceModelMessage[] {
  return original.map((message, index) =>
    index === original.length - 1
      ? {
          role: "user",
          content: `${message.content}\n\n你上一次的输出无法使用：${reason}。请重新输出，只写一个符合格式的 JSON 对象，不要有其他文字。`,
        }
      : message,
  );
}

/** 粗略估算：中文按一字一个，其他按三个字符一个，宁可偏大。 */
export function estimateTokens(text: string): number {
  let wide = 0;
  for (let index = 0; index < text.length; index += 1) if (text.charCodeAt(index) > 0x7f) wide += 1;
  return Math.ceil(wide + (text.length - wide) / 3);
}
