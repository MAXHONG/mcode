import { ConnectorError } from "@mcode/shared";
import { isObject } from "../shape.js";
import {
  COMMENT_REPLY,
  COMMENT_RESOLVE,
  COMMENT_UNREPLY,
  commentReply,
  commentResolve,
  commentUnreply,
} from "./commentSteps.js";
import type { StepKind } from "./scope.js";
import { SHEET_APPEND, SHEET_CODES, sheetAppend, sheetCodes } from "./sheetAppend.js";
import { SHEET_CELLS, sheetCells } from "./sheetCells.js";
import { sheetFill, sheetInsert } from "./sheetRebuild.js";
import { sheetRemove } from "./sheetRemove.js";
import { SHEET_FILL, SHEET_INSERT, SHEET_REMOVE } from "./sheetRowSteps.js";
import { SHEET_SORT, sheetSort } from "./sheetSort.js";
import { SHEET_UNVIEW, SHEET_VIEW, sheetUnview, sheetView } from "./sheetView.js";
import { TABLE_CELLS, tableCells } from "./tableCells.js";
import { TABLE_ADD, TABLE_REMOVE, tableAdd, tableRemove } from "./tableRows.js";
import { TABLE_UNVIEW, TABLE_VIEW, tableUnview, tableView } from "./tableView.js";
import { textInsert } from "./textInsert.js";
import { textRemove } from "./textRemove.js";
import { TEXT_INSERT, TEXT_REMOVE } from "./textStructure.js";
import { TEXT_UPDATE, textUpdate } from "./textUpdate.js";
import { VERSION_RESTORE, versionRestore } from "./versions.js";

/** 全部步骤，每一种恰好对应一次写请求。 */
const STEP_KINDS: Readonly<Record<string, StepKind<unknown>>> = {
  [TEXT_UPDATE]: textUpdate,
  [TEXT_INSERT]: textInsert,
  [TEXT_REMOVE]: textRemove,
  [SHEET_CELLS]: sheetCells,
  [SHEET_APPEND]: sheetAppend,
  [SHEET_CODES]: sheetCodes,
  [SHEET_REMOVE]: sheetRemove,
  [SHEET_INSERT]: sheetInsert,
  [SHEET_FILL]: sheetFill,
  [SHEET_SORT]: sheetSort,
  [SHEET_VIEW]: sheetView,
  [SHEET_UNVIEW]: sheetUnview,
  [TABLE_CELLS]: tableCells,
  [TABLE_ADD]: tableAdd,
  [TABLE_REMOVE]: tableRemove,
  [TABLE_VIEW]: tableView,
  [TABLE_UNVIEW]: tableUnview,
  [COMMENT_REPLY]: commentReply,
  [COMMENT_UNREPLY]: commentUnreply,
  [COMMENT_RESOLVE]: commentResolve,
  [VERSION_RESTORE]: versionRestore,
};

/** 从存下来的请求认出是哪一种步骤。 */
export function decodeRequest(request: string): { kind: StepKind<unknown>; body: unknown } {
  let body: unknown;
  try {
    body = JSON.parse(request);
  } catch {
    throw new ConnectorError("invalid-request");
  }
  const name = isObject(body) ? String(body.kind) : "";
  const kind = Object.hasOwn(STEP_KINDS, name) ? STEP_KINDS[name] : undefined;
  if (!kind) throw new ConnectorError("invalid-request");
  return { kind, body };
}
