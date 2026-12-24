import { ASSISTANT_LIMITS } from "@mcode/shared";
import { listDocuments } from "./documentStore.js";
import type { StepKind } from "./ledgerStore.js";
import { findItem, type ItemRow } from "./planStore.js";
import type { StepOrder } from "./stepWriter.js";

/** 同意 24 小时后失效。系统时间往回调过的也不算数。 */
export function isConsented(item: Pick<ItemRow, "state" | "approved_at">, now: number): boolean {
  if (item.state !== "approved" || item.approved_at === null) return false;
  return Math.abs(now - item.approved_at) <= ASSISTANT_LIMITS.consentMs;
}

/** 发出之前最后一刻从库里重读，不看内存，也不看对话。停止标记和认领由会话查。 */
export function consentFor(step: {
  kind: StepKind;
  itemId: string | null;
  document: number;
}): StepOrder["consented"] {
  return (db, task) => {
    switch (step.kind) {
      case "do": {
        const item = step.itemId === null ? null : findItem(db, step.itemId);
        return task.undoing === null && item !== null && isConsented(item, Date.now());
      }
      case "undo":
        return task.undoing === "values";
      case "restore":
        return (
          task.undoing === "version" &&
          listDocuments(db, task.id).some(
            ({ number, restore }) => number === step.document && restore === "approved",
          )
        );
      // 只撤掉自己刚建了一半的。
      case "cleanup":
        return true;
    }
  };
}
