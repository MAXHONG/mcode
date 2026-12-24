import { ConnectorError, type EditAction } from "@mcode/shared";
import { consentFor } from "./consent.js";
import { DocumentAccess } from "./documentAccess.js";
import type { OpenDocument } from "./documentBook.js";
import { listDocuments } from "./documentStore.js";
import { bodyOf, listSteps, type StepRow } from "./ledgerStore.js";
import { listItems } from "./planStore.js";
import { bookGivenUp, bookLate } from "./stepBooking.js";
import { removeHalfDone } from "./stepChain.js";
import { check, settleSent } from "./stepWriter.js";
import type { TaskSession } from "./taskSession.js";
import { isDocumentIssue, toTaskStop } from "./taskStop.js";

/**
 * 接手以后先核对停在 sending 的，再做别的；没有核对完之前一步都不发。mayResend 为 false 时只核对：用户又说了话，
 * 还不知道原来的计划要不要接着做。做到一半的一串也先放着，等接着做、退回或换了计划再处理。
 */
export async function settleSteps(
  session: TaskSession,
  { mayResend }: { mayResend: boolean },
): Promise<void> {
  const { taskId } = session;
  const pending = await session.read((db) => listSteps(db, taskId, "sending"));
  for (const step of pending) {
    await session.checkpoint();
    const document = await openFor(session, step);
    if (!document || !bodyOf(step)) {
      await session.save((db) => bookGivenUp(db, step, Date.now()));
      continue;
    }
    const consented = consentFor({
      kind: step.kind,
      itemId: step.item_id,
      document: step.document,
    });
    await settleSent(session, document, step, mayResend ? consented : null);
  }
  if (!mayResend) return;
  // 一串做到一半断开的：先撤掉已经建好的，再从头做。
  const half = await session.read((db) =>
    listSteps(db, taskId, "half").filter(({ first_id: firstId }) => firstId === null),
  );
  for (const first of half) {
    const document = await openFor(session, first);
    if (document) await removeHalfDone(session, document, first);
    else await session.save((db) => bookGivenUp(db, first, Date.now()));
  }
}

const MOVES_ROWS: ReadonlySet<EditAction> = new Set(["add-rows", "remove", "sort"]);

/**
 * 收尾时把说不清的再核对一次：现在已经是要写的样子的算写成，其余的等用户说明，不再写。
 * 要几步才做得完的一串不看：只看其中一步，不知道整件事做成没有。普通表格按行号加行、删行，后来又在同一张表里
 * 加过、删过的也不看：前后的行接上了，可能是后来那几步造成的。
 */
export async function recheckUnknown(session: TaskSession): Promise<void> {
  const { taskId } = session;
  const [all, items] = await session.read((db) => [
    listSteps(db, taskId, "settled"),
    new Map(listItems(db, taskId).map((item) => [item.id, item])),
  ]);
  const movedIn = (step: StepRow): string | null => {
    const item = step.item_id === null ? undefined : items.get(step.item_id);
    return item && MOVES_ROWS.has(item.action) ? `${step.document} ${item.grid_id}` : null;
  };
  for (const [index, step] of all.entries()) {
    const isOpen = step.kind === "do" && step.outcome === "unknown";
    if (!isOpen || step.follows === 1 || step.first_id !== null) continue;
    const body = bodyOf(step);
    const document = body && (await openFor(session, step));
    if (!document) continue;
    const grid = document.kind === "sheet" ? movedIn(step) : null;
    const isCovered = all
      .slice(index + 1)
      .some((later) => later.outcome !== "refused" && movedIn(later) === grid);
    if (grid !== null && isCovered) continue;
    const now = await check(session, document, step, body, null);
    if (now.some(({ state }) => state === "as-written"))
      await session.save((db) => bookLate(db, step, body, now, Date.now()));
  }
}

/** 这一篇已经打不开的返回 null；账号、网络的问题停下任务，下次再核对。 */
async function openFor(session: TaskSession, step: StepRow): Promise<OpenDocument | null> {
  try {
    const document = await new DocumentAccess(session).get(step.document);
    return document.online ? document : null;
  } catch (error) {
    if (isDocumentIssue(error)) return null;
    if (error instanceof ConnectorError) {
      const rows = await session.read((db) => listDocuments(db, session.taskId));
      const title = rows.find(({ number }) => number === step.document)?.title ?? null;
      throw toTaskStop(error, title);
    }
    throw error;
  }
}
