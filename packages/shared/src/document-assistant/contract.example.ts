import type { AssistantCard } from "./cards.js";
import type { AssistantDecision } from "./workbench.js";

/** 示例：点“开始”时，不用单独打勾的都算同意，有风险的只带上用户勾了的。 */
export function startPlan(
  taskId: string,
  card: Extract<AssistantCard, { kind: "plan" }>,
  ticked: ReadonlySet<string>,
): AssistantDecision {
  const accepted = card.items
    .filter((item) => item.danger === null || ticked.has(item.id))
    .map((item) => item.id);
  return { taskId, cardId: card.id, digest: card.digest, accepted };
}
