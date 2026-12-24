import { ConnectorError } from "@mcode/shared";
import type { ConnectorLogger } from "../../connectors/driver.js";
import type {
  EditApplyResult,
  EditPlaceNow,
  PreparedChange,
  SentStep,
} from "../../connectors/editingData.js";
import type { z } from "zod";
import type { OwnPerson } from "../ownIdentity.js";
import type { JsonObject } from "../shape.js";
import type { DingtalkTool, DingtalkWriteTool, GrantService, WriteService } from "../tools.js";
import type { WriteOutcome } from "../writeOutcome.js";

/** 一次操作的上下文：对着哪一篇、怎么读。 */
export interface EditScope {
  /** 文档的编号；AI 表格里就是 baseId。 */
  nodeId: string;
  signal: AbortSignal;
  logger: ConnectorLogger;
  read<S extends GrantService>(
    service: S,
    tool: DingtalkTool<S>,
    args: JsonObject,
  ): Promise<JsonObject>;
  /** 本人在钉钉里的编号；问不到时为 null。 */
  self(): Promise<OwnPerson | null>;
  pause(ms: number): Promise<void>;
}

/** 发一次写请求。只有 apply 拿得到它，而且每一步只调用一次。 */
export type Send = <S extends WriteService>(
  service: S,
  tool: DingtalkWriteTool<S>,
  args: JsonObject,
) => Promise<WriteOutcome>;

/** 一种步骤怎么发、怎么核对、怎么退回。request 就是存进库里的那一份，重启之后只有它。 */
export interface StepKind<R> {
  /** 再读一次目标，和 request 里记的不一样就抛 conflict；一样才发出。 */
  apply(
    scope: EditScope,
    request: R,
    send: Send,
    previous: string | null,
  ): Promise<EditApplyResult>;
  check(
    scope: EditScope,
    request: R,
    step: SentStep,
  ): Promise<{ places: EditPlaceNow[]; receipt: string | null }>;
  undo(scope: EditScope, request: R, step: SentStep): Promise<PreparedChange>;
}

/** 请求从库里取出来先核对外形，是别的版本写的、或坏了，就不发。 */
export function defineStep<R>(schema: z.ZodType<R>, kind: StepKind<R>): StepKind<unknown> {
  const read = (request: unknown): R => {
    const { data } = schema.safeParse(request);
    if (data === undefined) throw new ConnectorError("invalid-request");
    return data;
  };
  return {
    apply: async (scope, request, send, previous) =>
      kind.apply(scope, read(request), send, previous),
    check: async (scope, request, step) => kind.check(scope, read(request), step),
    undo: async (scope, request, step) => kind.undo(scope, read(request), step),
  };
}

export function encodeRequest(kind: string, request: object): string {
  return JSON.stringify({ kind, ...request });
}

/** 平台说一时忙、几秒就好的，自己等一等再发，最多再发这么多次；说要等更久的交给上层。 */
const BUSY_RETRIES = 3;
const BUSY_PATIENCE_MS = 3_000;

/**
 * 平台忙时没有做，等一会儿重来。send 每次都要从重新比对开始：万一上一次其实做了，内容对不上就不会再发。
 * 发过一次以后不能再用抛错来说，再出什么事都交回上一次的结果，由上层去核对。
 */
export async function sendWhileBusy<T extends { state: string }>(
  { pause, signal }: EditScope,
  send: () => Promise<T | Refused>,
): Promise<T | Refused> {
  let result = await send();
  for (let retry = 0; retry < BUSY_RETRIES; retry++) {
    if (!isRefused(result) || result.issue.code !== "rate-limited") break;
    const waitMs = (result.issue.retryAt ?? Infinity) - Date.now();
    if (waitMs > BUSY_PATIENCE_MS) break;
    try {
      await pause(Math.max(waitMs, 0));
      const next = await send();
      if (next.state === "not-permitted") break;
      result = next;
    } catch (error) {
      if (!signal.aborted && !(error instanceof ConnectorError)) throw error;
      break;
    }
  }
  return result;
}

type Refused = Extract<EditApplyResult, { state: "refused" }>;
const isRefused = (result: { state: string }): result is Refused => result.state === "refused";

/** 平台说做了：需要记下来的编号从回执里取，取不到也只是核对时多找一下。 */
export function toApplied(
  outcome: WriteOutcome,
  receipt: (body: JsonObject) => string | null = () => null,
): EditApplyResult {
  return outcome.state === "applied"
    ? { state: "applied", receipt: receipt(outcome.body) }
    : outcome;
}
