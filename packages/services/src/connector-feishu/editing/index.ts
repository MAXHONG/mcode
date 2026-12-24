import { ConnectorError } from "@mcode/shared";
import type { ConnectorSessionContext } from "#src/connectors/driver.js";
import type { ConnectorEditing } from "#src/connectors/editing.js";
import type {
  ConnectorDocumentRef,
  EditChange,
  EditStep,
  PreparedChange,
} from "#src/connectors/editingData.js";
import type { CallScope, FeishuApi } from "../apiClient.js";
import type { Fields } from "../payload.js";
import type { PeopleNames } from "../people.js";
import { missingScopes } from "../scopes.js";
import type { FeishuWriter } from "../writeClient.js";
import {
  prepareReply,
  prepareResolve,
  replyRemoveStep,
  replyStep,
  resolveStep,
} from "./commentSteps.js";
import { readComments } from "./commentThreads.js";
import { headingsOf, readDocx, visibleTexts } from "./docxDocument.js";
import { docxInsertStep, prepareInsert } from "./docxInsertStep.js";
import { docxRemoveStep, prepareBlockRemoval } from "./docxRemoveStep.js";
import { docxTextStep, prepareText } from "./docxTextStep.js";
import { createDocumentAccess, editableIdOf } from "./documents.js";
import {
  readStep,
  withoutClosed,
  type EditOperation,
  type EditTarget,
  type StepName,
} from "./operation.js";
import { prepareRowsAbove, totalExtendStep } from "./sheetAboveStep.js";
import { prepareSheetValues, sheetCellsStep } from "./sheetCellsStep.js";
import { sheetFormatStep } from "./sheetFormatStep.js";
import { sheetGrids, sheetRows } from "./sheetReading.js";
import { prepareSheetRemoval, sheetRemoveStep } from "./sheetRemoveStep.js";
import { prepareSheetRows, sheetAddStep, sheetInsertStep } from "./sheetRowsStep.js";
import {
  filterViewConditionStep,
  filterViewCreateStep,
  filterViewRemoveStep,
  prepareSheetView,
} from "./sheetViewStep.js";
import { tableGrids, tableRows } from "./tableReading.js";
import {
  prepareRecordRemoval,
  prepareRecordRows,
  tableAddStep,
  tableRemoveStep,
} from "./tableRowsStep.js";
import { prepareRecordValues, tableValuesStep } from "./tableValuesStep.js";
import {
  prepareTableView,
  viewCreateStep,
  viewFilterStep,
  viewRemoveStep,
} from "./tableViewStep.js";
import { changesSince, saveVersion } from "./versions.js";

export { editableKind, recognizeDocument } from "./documents.js";

// 每种步骤的内容由它自己写、自己读，见 operation.ts 的 stepOf。
const OPERATIONS: Record<StepName, EditOperation<never>> = {
  "docx-text": docxTextStep,
  "docx-insert": docxInsertStep,
  "docx-remove": docxRemoveStep,
  "records-set": tableValuesStep,
  "records-add": tableAddStep,
  "records-remove": tableRemoveStep,
  "view-create": viewCreateStep,
  "view-filter": viewFilterStep,
  "view-remove": viewRemoveStep,
  "cells-set": sheetCellsStep,
  "cells-format": sheetFormatStep,
  "rows-add": sheetAddStep,
  "rows-insert": sheetInsertStep,
  "rows-remove": sheetRemoveStep,
  "total-extend": totalExtendStep,
  "filter-view-create": filterViewCreateStep,
  "filter-view-condition": filterViewConditionStep,
  "filter-view-remove": filterViewRemoveStep,
  "comment-reply": replyStep,
  "comment-resolve": resolveStep,
  "reply-remove": replyRemoveStep,
};

function operationOf(request: string) {
  const { name, write, content } = readStep(request);
  return { operation: OPERATIONS[name] as EditOperation<object>, write, content };
}

interface OpenOptions {
  priority?: CallScope["priority"];
  /** 评论授权要自己核对，没有时不联网。 */
  grant?: EditStep["grant"];
}

interface EditingDependencies {
  api: FeishuApi;
  writer: FeishuWriter;
  people: PeopleNames;
  context: Pick<ConnectorSessionContext, "now">;
  wait(ms: number, signal: AbortSignal): Promise<void>;
  scopeOf(signal: AbortSignal, priority: CallScope["priority"]): CallScope;
}

/** 公司文档助手用的那一面。改平台内容的只有 apply 和 saveVersion，都从 writer 发出。 */
export function createEditing(deps: EditingDependencies): ConnectorEditing {
  const { api, writer, people, scopeOf } = deps;
  const now = () => deps.context.now();
  const { closed } = writer;
  const access = createDocumentAccess(api, closed, now);

  /** 用户在等的优先；正在执行的任务遇到限流可以慢慢等。 */
  const open = async (
    { remoteId }: ConnectorDocumentRef,
    signal: AbortSignal,
    { priority = "interactive", grant = "edit" }: OpenOptions = {},
  ): Promise<EditTarget> => {
    const { type, token } = editableIdOf(remoteId);
    const scope = scopeOf(signal, priority);
    if (grant === "comments") {
      const { scopes } = await api.account(scope);
      if (missingScopes("comments", scopes).length > 0)
        throw new ConnectorError("permission-missing");
    }
    await access.assertReadable({ type, token }, scope);
    const wait = (ms: number) => deps.wait(ms, scope.signal);
    return { api, people, scope, now, wait, closed, document: token, type };
  };

  return {
    locate: (url, signal) => access.locate(url, scopeOf(signal, "interactive")),
    inspect: ({ remoteId }, signal) =>
      access.inspect(editableIdOf(remoteId), scopeOf(signal, "interactive")),

    async outline(ref, signal) {
      const target = await open(ref, signal);
      switch (target.type) {
        case "docx":
          return { headings: headingsOf(await readDocx(target)), grids: [] };
        case "bitable":
          return { headings: [], grids: await tableGrids(target) };
        case "sheet":
          return { headings: [], grids: await sheetGrids(target) };
      }
    },
    async blocks(ref, _cursor, signal) {
      const target = await open(ref, signal);
      if (target.type !== "docx") throw new ConnectorError("invalid-request");
      // 位置和标题要看完整篇才知道，所以一次给完。
      const document = await readDocx(target);
      return { items: visibleTexts(document), nextCursor: null, unread: document.unread };
    },
    async rows(ref, { gridId, cursor }, signal) {
      const target = await open(ref, signal);
      switch (target.type) {
        case "bitable":
          return tableRows(target, gridId, cursor);
        case "sheet":
          return sheetRows(target, gridId);
        case "docx":
          throw new ConnectorError("invalid-request");
      }
    },
    async comments(ref, { row, cursor }, signal) {
      const target = await open(ref, signal, { grant: "comments" });
      if (row || target.type === "bitable") throw new ConnectorError("invalid-request");
      return readComments(target, cursor);
    },

    async prepare(ref, change, signal) {
      const isComment = change.action === "reply" || change.action === "resolve";
      const target = await open(ref, signal, { grant: isComment ? "comments" : "edit" });
      return withoutClosed(await prepareChange(target, change), closed);
    },

    async apply(ref, { request, grant, previous }, permitted, signal) {
      const target = await open(ref, signal, { priority: "background", grant });
      const { operation, write, content } = operationOf(request);
      const outcome = await writer.send(
        {
          write,
          document: target.document,
          ready: () => operation.ready(target, content, previous),
          permitted,
        },
        target.scope.signal,
      );
      switch (outcome.state) {
        case "applied":
          return { state: "applied", receipt: receiptOf(operation, outcome.data, content) };
        case "unknown":
          return { state: "unknown", receipt: null };
        default:
          return outcome;
      }
    },

    async check(ref, step, signal) {
      const target = await open(ref, signal, { priority: "background", grant: step.grant });
      const { operation, content } = operationOf(step.request);
      return operation.check(target, content, step);
    },

    async prepareUndo(ref, step, signal) {
      const target = await open(ref, signal, { grant: step.grant });
      const { operation, content } = operationOf(step.request);
      return withoutClosed(await operation.undo(target, content, step), closed);
    },

    saveVersion: ({ remoteId }, name, signal) =>
      saveVersion(api, writer, editableIdOf(remoteId), name, scopeOf(signal, "interactive")),
    changesSince: ({ remoteId }, versionId, signal) =>
      changesSince(api, people, editableIdOf(remoteId), versionId, scopeOf(signal, "interactive")),
    /** 飞书没有整篇退回的接口，存的版本都写明了不能退回。 */
    async prepareRestore() {
      throw new ConnectorError("invalid-request");
    },
  };
}

function prepareChange(target: EditTarget, change: EditChange): Promise<PreparedChange> {
  // 多维表格的评论没有公开的接口。
  if (target.type !== "bitable" && change.action === "reply") return prepareReply(target, change);
  if (target.type !== "bitable" && change.action === "resolve")
    return prepareResolve(target, change);
  switch (target.type) {
    case "docx":
      if (change.action === "set-text") return prepareText(target, change);
      if (change.action === "insert-text") return prepareInsert(target, change);
      if (change.action === "remove") return prepareBlockRemoval(target, change);
      break;
    case "bitable":
      if (change.action === "set-values") return prepareRecordValues(target, change);
      if (change.action === "add-rows") return prepareRecordRows(target, change);
      if (change.action === "remove") return prepareRecordRemoval(target, change);
      if (change.action === "add-view") return prepareTableView(target, change);
      break;
    case "sheet":
      if (change.action === "set-values") return prepareSheetValues(target, change);
      if (change.action === "add-rows")
        return change.above
          ? prepareRowsAbove(target, change, change.above)
          : prepareSheetRows(target, change);
      if (change.action === "remove") return prepareSheetRemoval(target, change);
      if (change.action === "add-view") return prepareSheetView(target, change);
      break;
  }
  throw new ConnectorError("invalid-request");
}

/** 平台已经说写成了：回执的形状不对只是认不出写到了哪里，交给核对去找。 */
function receiptOf(operation: EditOperation<object>, data: Fields, content: object): string | null {
  try {
    return operation.receiptOf?.(data, content) ?? null;
  } catch (error) {
    if (error instanceof ConnectorError) return null;
    throw error;
  }
}
