import type { ConnectorIssueCode } from "@mcode/shared";
import type { EditApplyResult } from "../connectors/editingData.js";
import type { ToolFailure } from "./failures.js";
import type { JsonObject } from "./shape.js";

/** 一次写请求的结果。applied 只表示平台说做了，写成什么样由各类文档自己核对。 */
export type WriteOutcome =
  | { state: "applied"; body: JsonObject }
  | Exclude<EditApplyResult, { state: "applied" }>;

/**
 * 平台回了错误码，但意思是“说不清做没做”或“做了一部分”：去重值重复说明前一次可能已经做了，
 * 内部错误也可能发生在写完之后。
 */
const UNCERTAIN_CODE =
  /unknown(?:_?error)?$|unconfirmed|partial|duplicate_client_token|request_id_conflict|internal|system|server|exception/iu;

/** 不带错误码、只在文案里说的，有这几种意思就够明确了。 */
const CLEAR_REFUSALS: ReadonlySet<ConnectorIssueCode> = new Set([
  "document-forbidden",
  "document-restricted",
  "document-removed",
  "document-unsupported",
  "blocked-by-admin",
]);

/** 发出去之后收到的失败，是不是平台明确说没有做。拿不准的都算说不清，由核对去看。 */
export function isClearRefusal(failure: ToolFailure): boolean {
  if (["throttled", "busy", "unauthorized"].includes(failure.kind)) return true;
  if (failure.kind !== "final") return false;
  if (CLEAR_REFUSALS.has(failure.code)) return true;
  return failure.platformCode !== undefined && !UNCERTAIN_CODE.test(failure.platformCode);
}
