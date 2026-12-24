import { createHash } from "node:crypto";
import { ConnectorError, type EditLoss, type EditSkipReason, type EditSpot } from "@mcode/shared";
import type {
  EditPlaceNow,
  EditStep,
  EditStepPlace,
  PreparedChange,
  SentStep,
  SkippedPlace,
} from "#src/connectors/editingData.js";
import type { CallScope, FeishuApi } from "../apiClient.js";
import type { Fields } from "../payload.js";
import type { PeopleNames } from "../people.js";
import { writeRoute, type WriteContent, type WriteName } from "../writeRoutes.js";

/** 一次操作里用到的东西。 */
export interface EditTarget {
  api: FeishuApi;
  people: PeopleNames;
  scope: CallScope;
  now(): number;
  wait(ms: number): Promise<void>;
  /** 平台没有开放给应用的写请求，见 FeishuWriter.closed。 */
  closed: ReadonlySet<WriteName>;
  /** 文档的 token。 */
  document: string;
  type: "docx" | "sheet" | "bitable";
}

/** 每一种步骤：用哪个写请求，结果不明、核对又是原样时能不能原样再发。 */
const STEPS = {
  "docx-text": { write: "docx-update", resend: "idempotency-key" },
  "docx-insert": { write: "docx-insert", resend: "idempotency-key" },
  "docx-remove": { write: "docx-delete", resend: "never" },
  "records-set": { write: "records-update", resend: "same-result" },
  "records-add": { write: "records-create", resend: "idempotency-key" },
  "records-remove": { write: "records-delete", resend: "same-result" },
  "view-create": { write: "view-create", resend: "never" },
  "view-filter": { write: "view-update", resend: "same-result" },
  "view-remove": { write: "view-delete", resend: "same-result" },
  "cells-set": { write: "sheet-values", resend: "same-result" },
  "cells-format": { write: "sheet-style", resend: "same-result" },
  "rows-add": { write: "sheet-append", resend: "never" },
  "rows-insert": { write: "sheet-prepend", resend: "never" },
  "rows-remove": { write: "sheet-delete-rows", resend: "never" },
  "total-extend": { write: "sheet-values", resend: "same-result" },
  // 视图编号是自己定的，平台不会建出两个。
  "filter-view-create": { write: "filter-view-create", resend: "idempotency-key" },
  "filter-view-condition": { write: "filter-view-condition", resend: "same-result" },
  "filter-view-remove": { write: "filter-view-delete", resend: "same-result" },
  "comment-reply": { write: "comment-reply", resend: "never" },
  "comment-resolve": { write: "comment-resolve", resend: "same-result" },
  "reply-remove": { write: "reply-delete", resend: "same-result" },
} as const satisfies Record<string, { write: WriteName; resend: EditStep["resend"] }>;

export type StepName = keyof typeof STEPS;

export interface Checked {
  places: EditPlaceNow[];
  receipt: string | null;
}

/** 一种步骤怎么再读一遍、怎么核对、怎么退回。R 是它存在步骤里的内容。 */
export interface EditOperation<R> {
  /** 再读一遍目标，不是原样时抛 conflict；返回要发的内容。 */
  ready(target: EditTarget, request: R, previous: string | null): Promise<WriteContent>;
  /** 平台返回里能认出写到了哪里的东西；形状不对时返回 null，由核对去找。 */
  receiptOf?(data: Fields, request: R): string | null;
  check(target: EditTarget, request: R, step: SentStep): Promise<Checked>;
  undo(target: EditTarget, request: R, step: SentStep): Promise<PreparedChange>;
}

export function stepOf<R extends object>(
  name: StepName,
  request: R,
  places: readonly EditStepPlace[],
): EditStep {
  const { write, resend } = STEPS[name];
  const { grant } = writeRoute(write);
  return { request: JSON.stringify({ step: name, ...request }), grant, resend, places };
}

export function readStep(request: string): { name: StepName; write: WriteName; content: object } {
  const content: unknown = JSON.parse(request);
  if (typeof content === "object" && content !== null && "step" in content) {
    const { step } = content;
    if (typeof step === "string" && Object.hasOwn(STEPS, step)) {
      const name = step as StepName;
      return { name, write: STEPS[name].write, content };
    }
  }
  throw new ConnectorError("invalid-request");
}

export function prepared(
  steps: EditStep[],
  skipped: readonly SkippedPlace[] = [],
  affectsEveryone = false,
): PreparedChange {
  return { steps, skipped, affectsEveryone };
}

/** 用户要删的几处；加得回来的，要在计划里说明哪些内容加不回来。 */
export function preparedRemoval(
  steps: EditStep[],
  skipped: readonly SkippedPlace[],
  loses: readonly EditLoss[],
): PreparedChange {
  const isUndoable = steps.some(({ places }) => places.some(({ undoable }) => undoable));
  return { ...prepared(steps, skipped), ...(isUndoable ? { undoLoses: loses } : {}) };
}

/** 平台没有开放的几步不放进计划，请用户自己动手；一串里有一步做不了，整串都不做。 */
export function withoutClosed(plan: PreparedChange, closed: EditTarget["closed"]): PreparedChange {
  if (closed.size === 0) return plan;
  const chains: EditStep[][] = [];
  for (const step of plan.steps)
    if (step.followsPrevious) chains.at(-1)!.push(step);
    else chains.push([step]);
  const isClosed = ({ request }: EditStep) => closed.has(readStep(request).write);
  const [refused, steps] = [
    chains.filter((chain) => chain.some(isClosed)),
    chains.filter((chain) => !chain.some(isClosed)).flat(),
  ];
  const byHand = refused.flatMap(([first]) =>
    first!.places.map((place) => skipPlace(place.item, place, "by-hand")),
  );
  return { ...plan, steps, skipped: [...plan.skipped, ...byHand] };
}

/** 退回时跳过的一处：item 是它在 step.places 里的下标。 */
export function skipPlace(
  item: number,
  { spot, columnId }: Pick<EditStepPlace, "spot" | "columnId">,
  reason: EditSkipReason,
): SkippedPlace {
  return { item, columnId, spot, reason };
}

export function skipAll(step: SentStep, reason: EditSkipReason): PreparedChange {
  return prepared(
    [],
    step.places.map((place, item) => skipPlace(item, place, reason)),
  );
}

export const WHOLE_DOCUMENT: EditSpot = { kind: "document" };

export function chunks<T>(items: readonly T[], size: number): T[][] {
  const parts: T[][] = [];
  for (let from = 0; from < items.length; from += size) parts.push(items.slice(from, from + size));
  return parts;
}

/** 内容的摘要；键的顺序不影响结果，平台两次返回的顺序可能不同。 */
export function digestOf(value: unknown): string {
  const text = JSON.stringify(value, (_, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : 1)))
      : item,
  );
  return createHash("sha256")
    .update(text ?? "")
    .digest("base64url")
    .slice(0, 16);
}
