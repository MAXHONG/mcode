import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { ConnectorError, type ConnectorIssueCode } from "@mcode/shared";
import type { EditApplyResult, EditPlaceNow, EditStep } from "#src/connectors/editingData.js";
import type { AssistantDb } from "./database.js";
import type { OnlineDocument, OpenDocument } from "./documentBook.js";
import {
  bodyOf,
  deleteStep,
  findStep,
  insertStep,
  type LedgerPlace,
  type StepBody,
  type StepKind,
  type StepRow,
  toSentStep,
  updateChange,
  updateStep,
} from "./ledgerStore.js";
import { bookStep, type Verdict } from "./stepBooking.js";
import type { TaskSession } from "./taskSession.js";
import { isAccountIssue, isDocumentIssue, TaskStop, toTaskStop } from "./taskStop.js";
import type { TaskRow } from "./taskStore.js";

/** 核对时遇到这些，内容以后也读不出来，不必留着等下一次。 */
const UNREADABLE: ReadonlySet<ConnectorIssueCode> = new Set([
  "platform-changed",
  "internal",
  "conflict",
]);

/** 一次平台请求最多等 30 秒，再留一倍的时间。 */
const LATE_ARRIVAL_MS = 60_000;

type SentResult = Exclude<EditApplyResult, { state: "not-permitted" }>;

/** 要发出的一步。 */
export interface StepOrder {
  kind: StepKind;
  document: OpenDocument;
  itemId: string | null;
  step: EditStep;
  places: LedgerPlace[];
  /** 一串里前面几步的结果；自己是第一步时为 null。 */
  chain: { firstId: string; receipt: string | null } | null;
  /** 这一处后面还有几步。 */
  follows: boolean;
  /** 从库里重读同意；停止标记和认领由会话查。 */
  consented(db: AssistantDb, task: TaskRow): boolean;
}

export type StepOutcome =
  | { state: "settled"; step: StepRow; verdicts: Verdict[] }
  /** 有一处已经不是原样，整步都没有发出。 */
  | { state: "conflict" }
  /** 只和这一篇有关，没有发出。 */
  | { state: "document-failed"; error: ConnectorError };

/** 写平台的唯一出口：先把步骤存成 sending，再发，再核对，再记结果。 */
export async function sendStep(session: TaskSession, order: StepOrder): Promise<StepOutcome> {
  // 一处的后几次请求不看停止：做完这一处再停。
  if (order.chain) session.hard.throwIfAborted();
  else await session.checkpoint();
  const online = order.document.online!;
  const id = randomUUID();
  const body: StepBody = {
    request: order.step.request,
    previous: order.chain?.receipt ?? null,
    receipt: null,
    places: order.places,
  };
  await session.save((db, task) => {
    insertStep(
      db,
      {
        id,
        task_id: task.id,
        item_id: order.itemId,
        kind: order.kind,
        document: order.document.number,
        first_id: order.chain?.firstId ?? null,
        needs_grant: order.step.grant,
        resend: order.step.resend,
        follows: order.follows,
        body,
      },
      Date.now(),
    );
    markSending(db, order);
  });
  const unsend = () =>
    session.save((db) => {
      deleteStep(db, id);
      unmarkSending(db, order);
    });
  let result: EditApplyResult;
  try {
    const { step, chain, consented } = order;
    result = await apply(session, online, step.grant, body, { consented, isFollowing: !!chain });
  } catch (error) {
    // 抛错就是确定没有发出；不认识的错误留在 sending，接着做时先核对。
    if (!(error instanceof ConnectorError)) throw error;
    await unsend();
    if (error.code === "conflict") return { state: "conflict" };
    if (isDocumentIssue(error)) return { state: "document-failed", error };
    session.hard.throwIfAborted();
    throw toTaskStop(error, order.document.title);
  }
  if (result.state === "not-permitted") {
    await unsend();
    await session.checkpoint();
    // 不是停止，也没有换人：心跳停过，或者同意过期了。
    throw new TaskStop({ reason: "interrupted" });
  }
  const step = (await session.read((db) => findStep(db, id)))!;
  return settle(session, order.document, step, result, order.consented);
}

/** 核对一步。中断以后不知道平台返回了什么的，按不确定处理。consented 为 null 时不再发。 */
export async function settleSent(
  session: TaskSession,
  document: OpenDocument,
  step: StepRow,
  consented: StepOrder["consented"] | null,
): Promise<StepOutcome> {
  return settle(session, document, step, { state: "unknown", receipt: null }, consented);
}

async function settle(
  session: TaskSession,
  document: OpenDocument,
  step: StepRow,
  first: SentResult,
  consented: StepOrder["consented"] | null,
): Promise<StepOutcome> {
  const { timings } = session.parts;
  const body = bodyOf(step)!;
  let result = first;
  let now = await check(session, document, step, body, result);
  const isUntouched = () => now.every(({ state }) => state === "as-before");
  const recheck = async (waitMs: number) => {
    await delay(waitMs, undefined, { signal: session.hard });
    now = await check(session, document, step, body, null);
  };
  let sentAt = step.sent_at;
  for (let canResend = consented !== null && step.resent === 0; ; canResend = false) {
    let isRepeatable: boolean;
    if (result.state === "refused") {
      const wait = Math.max((result.issue.retryAt ?? 0) - Date.now(), 0);
      isRepeatable = result.issue.code === "rate-limited" && wait <= timings.shortWaitMs;
      if (canResend && isRepeatable && isUntouched()) await recheck(wait);
    } else {
      isRepeatable = result.state === "unknown" && step.resend !== "never";
      for (const waitMs of timings.recheckDelaysMs) {
        // 重启以后再看的，早就过了平台还可能写进去的时候。
        const isOver = Date.now() - sentAt > LATE_ARRIVAL_MS;
        if (isOver || !now.some(({ state }) => state === "as-before")) break;
        await recheck(waitMs);
      }
    }
    if (!canResend || !isRepeatable || !isUntouched()) break;
    const again = await resend(session, document, step, body, consented!);
    if (!again) {
      now = await check(session, document, step, body, null);
      break;
    }
    result = again;
    sentAt = Date.now();
    now = await check(session, document, step, body, result);
  }
  const isMixed = now.some(({ state }) => state === "as-written");
  // 写的是确定的值、又没有再发过：重新比过再写，迟到的那次写进来结果也一样。
  const isSafeToPlan =
    step.resend === "same-result" && consented === null && result.state === "unknown";
  const canRetry = isSafeToPlan || (isMixed && step.resend !== "never");
  const verdicts = now.map((place) => verdictOf(place, result, canRetry));
  await session.save((db) => bookStep(db, step, body, verdicts, Date.now()));
  const stop = stopAfter(document, body, now, result);
  if (stop) throw stop;
  const settled = (await session.read((db) => findStep(db, step.id)))!;
  return { state: "settled", step: settled, verdicts };
}

/** 读回来看写进去没有。读不到时步骤留在 sending，停下任务，接着做时先核对它。 */
export async function check(
  session: TaskSession,
  document: OpenDocument,
  step: StepRow,
  body: StepBody,
  result: SentResult | null,
): Promise<EditPlaceNow[]> {
  const { account, ref } = document.online!;
  if (result && result.state !== "refused" && result.receipt) {
    body.receipt = result.receipt;
    // 新建的编号只有这里有，断在核对之前也要能找回来。
    await session.save((db) => updateStep(db, step.id, { body: JSON.stringify(body) }));
  }
  const sent = toSentStep(step.needs_grant, body);
  try {
    const { places, receipt } = await session.parts.editing.check(account, ref, sent, session.hard);
    if (places.length !== body.places.length) throw new ConnectorError("platform-changed");
    body.receipt = receipt ?? body.receipt;
    return places;
  } catch (error) {
    session.hard.throwIfAborted();
    if (!(error instanceof ConnectorError)) throw error;
    if (UNREADABLE.has(error.code) || isDocumentIssue(error))
      return body.places.map(() => ({ state: "unclear" }));
    throw toTaskStop(error, document.title);
  }
}

/** 核对过几次仍是原样，把同一个请求再发一次。先记下再发过，断在这里也不会发第三次。 */
async function resend(
  session: TaskSession,
  document: OpenDocument,
  step: StepRow,
  body: StepBody,
  consented: StepOrder["consented"],
): Promise<SentResult | null> {
  await session.save((db) => updateStep(db, step.id, { resent: 1 }));
  const notSent = () => session.save((db) => updateStep(db, step.id, { resent: 0 }));
  try {
    const isFollowing = step.first_id !== null;
    const permission = { consented, isFollowing };
    const result = await apply(session, document.online!, step.needs_grant, body, permission);
    if (result.state !== "not-permitted") return result;
  } catch (error) {
    if (!(error instanceof ConnectorError)) throw error;
    if (error.code === "conflict" || isDocumentIssue(error)) return null;
    await notSent();
    session.hard.throwIfAborted();
    throw toTaskStop(error, document.title);
  }
  // 停在 sending：第一次到底有没有写进去还不知道，接着做时先核对，再决定要不要发。
  await notSent();
  await session.checkpoint();
  throw new TaskStop({ reason: "interrupted" });
}

function apply(
  session: TaskSession,
  { account, ref }: OnlineDocument,
  grant: EditStep["grant"],
  { request, previous }: StepBody,
  { consented, isFollowing }: { consented: StepOrder["consented"]; isFollowing: boolean },
): Promise<EditApplyResult> {
  return session.parts.editing.apply(
    account,
    ref,
    { request, grant, previous },
    () => session.permitted(consented, isFollowing),
    session.hard,
  );
}

function verdictOf(now: EditPlaceNow, result: SentResult, canRetry: boolean): Verdict {
  if (now.state === "as-written")
    return { state: "written", shown: now.shown, place: now.place, mark: now.mark };
  const issue = result.state === "refused" ? result.issue : null;
  if (now.state !== "as-before") return { state: "unknown", issue };
  if (!issue) return canRetry ? { state: "again" } : { state: "unknown", issue };
  return isAccountIssue(issue.code) ? { state: "again" } : { state: "refused", issue };
}

/** 清单里这几处显示成正在写；没有发出时照原样改回去。 */
function markSending(db: AssistantDb, { kind, places, chain }: StepOrder): void {
  for (const { changeId, spot, before, after } of places) {
    if (!changeId) continue;
    if (kind === "undo") updateChange(db, changeId, { state: "sending", undoing: 1 });
    else if (kind === "do" && !chain)
      updateChange(db, changeId, { state: "sending", spot: JSON.stringify(spot), before, after });
  }
}

function unmarkSending(db: AssistantDb, { kind, places, chain }: StepOrder): void {
  for (const { changeId } of places) {
    if (!changeId) continue;
    if (kind === "undo") updateChange(db, changeId, { state: "applied", undoing: 0 });
    else if (kind === "do" && !chain) updateChange(db, changeId, { state: "ready" });
  }
}

/** 记完这一步以后要不要停下整个任务。 */
function stopAfter(
  document: OpenDocument,
  body: StepBody,
  now: readonly EditPlaceNow[],
  result: SentResult,
): TaskStop | null {
  // 按行号、序号删的，说不清删掉的是不是那几处，再做下去可能越删越错。
  const isRemoval = body.places.some(({ before, after }) => before !== null && after === null);
  if (isRemoval && now.some(({ state }) => state === "unclear"))
    return new TaskStop({ reason: "unsafe-removal" });
  if (result.state !== "refused" || !isAccountIssue(result.issue.code)) return null;
  if (now.every(({ state }) => state === "as-written")) return null;
  return new TaskStop({ reason: "connector", issue: result.issue, document: document.title });
}
