import type { ConnectorsSummary } from "./contract.js";

/** 示例：资料库空状态是否给出“连接钉钉或飞书”。 */
export function suggestsConnecting(summary: ConnectorsSummary): boolean {
  return summary.available && summary.accounts === 0;
}
