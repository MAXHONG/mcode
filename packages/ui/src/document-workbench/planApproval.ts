import type { AssistantCard, AssistantNotice } from "@mcode/shared";

export type PlanCardData = Extract<AssistantCard, { kind: "plan" }>;
export type GrantNotice = Extract<AssistantNotice, { kind: "needs-grant" }>;

/** 现在点“开始”会怎样。按钮和整句只写“开始”用的是同一份判断。 */
export type PlanApproval =
  | { state: "ready"; accepted: string[] }
  /** 先去授权，授权好了接着开始。isLast 为 false 时另一个产品也要授权，授权完这一个还不能开始。 */
  | { state: "needs-grant"; accepted: string[]; grant: GrantNotice; isLast: boolean }
  /** 在等管理员审核。 */
  | { state: "reviewing" }
  /** 同一篇正在被另一个任务修改。 */
  | { state: "in-use" }
  /** 每一项都要单独打勾，还一个都没有勾。 */
  | { state: "nothing" };

export function planApproval(card: PlanCardData, ticked: readonly string[]): PlanApproval {
  const accepted = card.items
    .filter((item) => item.danger === null || ticked.includes(item.id))
    .map((item) => item.id);
  if (accepted.length === 0) return { state: "nothing" };
  if (card.notices.some((notice) => notice.kind === "in-use")) return { state: "in-use" };
  const grants = card.notices.filter((notice) => notice.kind === "needs-grant");
  if (grants.some((grant) => grant.reviewing)) return { state: "reviewing" };
  const grant = grants[0];
  return grant
    ? { state: "needs-grant", accepted, grant, isLast: grants.length === 1 }
    : { state: "ready", accepted };
}

/**
 * 打字说“好的”时，还不能直接开始的原因：有单独打勾的项没有勾，或者里面有收不回来的，都请用户自己去点按钮。
 * 计划留着，不当成新的要求。
 */
export function approvalHint(
  card: PlanCardData,
  ticked: readonly string[],
): "unticked" | "useStart" | null {
  if (untickedItems(card, ticked).length > 0) return "unticked";
  const irreversible =
    card.notices.some(({ kind }) => kind === "notifies") ||
    card.items.some(({ danger }) => danger === "irreversible");
  return irreversible ? "useStart" : null;
}

/** 要单独打勾、还没有勾的，点“开始”也不会做。 */
export function untickedItems(card: PlanCardData, ticked: readonly string[]) {
  return card.items.filter((item) => item.danger !== null && !ticked.includes(item.id));
}

/** 按钮上写的字，打字同意时的提示要和它一致。 */
export function startLabelId({ state }: PlanApproval): string {
  if (state === "needs-grant") return "plan.grantAndStart";
  return state === "reviewing" ? "plan.reviewing" : "plan.start";
}
