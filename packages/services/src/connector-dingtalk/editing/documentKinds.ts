import { ConnectorError, type EditableKind } from "@mcode/shared";
import type { ConnectorDocumentReading } from "../../connectors/editing.js";
import type {
  EditAbilities,
  EditChange,
  EditOutline,
  PreparedChange,
} from "../../connectors/editingData.js";
import { prepareReply, prepareResolve } from "./commentSteps.js";
import { readDocumentComments } from "./documentComments.js";
import { readRowComments } from "./rowComments.js";
import type { EditScope } from "./scope.js";
import { prepareRowsAbove } from "./sheetAbove.js";
import { prepareAddRows } from "./sheetAppend.js";
import { prepareSetValues } from "./sheetCells.js";
import { readRows, readSheetOutline } from "./sheetReading.js";
import { prepareRemoveRows } from "./sheetRemove.js";
import { prepareSort } from "./sheetSort.js";
import { prepareAddView } from "./sheetView.js";
import { prepareTableValues } from "./tableCells.js";
import { readTableOutline, readTableRows } from "./tableReading.js";
import { prepareAddRecords, prepareRemoveRecords } from "./tableRows.js";
import { prepareAddTableView } from "./tableView.js";
import { readBlocks, readOutline } from "./textDocument.js";
import { prepareInsertText } from "./textInsert.js";
import { prepareRemoveText } from "./textRemove.js";
import { prepareSetText } from "./textUpdate.js";
import { VERSION_KEPT_DAYS } from "./versions.js";

type Reading<K extends "blocks" | "rows" | "comments"> = (
  scope: EditScope,
  input: Parameters<ConnectorDocumentReading[K]>[1],
) => ReturnType<ConnectorDocumentReading[K]>;

/** 一类文档能做什么、怎么读、怎么把改动拆成步骤。没有写的读法表示这一类没有。 */
export interface DocumentKind {
  abilities: EditAbilities;
  outline(scope: EditScope): Promise<EditOutline>;
  blocks?: Reading<"blocks">;
  rows?: Reading<"rows">;
  comments: Reading<"comments">;
  prepare(scope: EditScope, change: EditChange): Promise<PreparedChange>;
}

const unsupported = () => new ConnectorError("invalid-request");

const text: DocumentKind = {
  abilities: {
    actions: ["set-text", "insert-text", "remove", "reply", "resolve"],
    version: { restorable: true, keptDays: VERSION_KEPT_DAYS },
    comments: { by: "document", needsGrant: true },
  },
  outline: readOutline,
  blocks: (scope) => readBlocks(scope),
  comments: (scope, { cursor }) => readDocumentComments(scope, "text", cursor),
  async prepare(scope, change) {
    switch (change.action) {
      case "set-text":
        return prepareSetText(scope, change);
      case "insert-text":
        return prepareInsertText(scope, change);
      case "remove":
        return prepareRemoveText(scope, change);
      case "reply":
        return prepareReply(scope, change);
      case "resolve":
        return prepareResolve(scope, change);
      default:
        throw unsupported();
    }
  },
};

const sheet: DocumentKind = {
  abilities: {
    actions: ["set-values", "add-rows", "remove", "sort", "add-view", "reply", "resolve"],
    version: { restorable: true, keptDays: VERSION_KEPT_DAYS },
    comments: { by: "document", needsGrant: true },
    addRowsAbove: true,
  },
  outline: readSheetOutline,
  rows: readRows,
  comments: (scope, { cursor }) => readDocumentComments(scope, "sheet", cursor),
  async prepare(scope, change) {
    switch (change.action) {
      case "set-values":
        return prepareSetValues(scope, change);
      case "add-rows":
        return change.above
          ? prepareRowsAbove(scope, change, change.above)
          : prepareAddRows(scope, change);
      case "remove":
        return prepareRemoveRows(scope, change);
      case "sort":
        return prepareSort(scope, change);
      case "add-view":
        return prepareAddView(scope, change);
      case "reply":
        return prepareReply(scope, change);
      case "resolve":
        return prepareResolve(scope, change);
      default:
        throw unsupported();
    }
  },
};

const table: DocumentKind = {
  abilities: {
    actions: ["set-values", "add-rows", "remove", "add-view", "reply"],
    version: null,
    comments: { by: "row", needsGrant: false },
  },
  outline: readTableOutline,
  rows: readTableRows,
  async comments(scope, { row }) {
    if (!row) throw unsupported();
    return readRowComments(scope, row);
  },
  async prepare(scope, change) {
    switch (change.action) {
      case "set-values":
        return prepareTableValues(scope, change);
      case "add-rows":
        return prepareAddRecords(scope, change);
      case "remove":
        return prepareRemoveRecords(scope, change);
      case "add-view":
        return prepareAddTableView(scope, change);
      case "reply":
        return prepareReply(scope, change);
      default:
        throw unsupported();
    }
  },
};

const DOCUMENT_KINDS: Readonly<Record<EditableKind, DocumentKind>> = {
  text,
  sheet,
  table,
};

const KIND_BY_EXTENSION: Readonly<Record<string, EditableKind>> = {
  adoc: "text",
  axls: "sheet",
  able: "table",
};

/** 按扩展名分；脑图、白板、Word 文件等改不了，返回 null。 */
export function editableKind(extension: string): EditableKind | null {
  return KIND_BY_EXTENSION[extension] ?? null;
}

export function documentKind(kind: EditableKind): DocumentKind {
  return DOCUMENT_KINDS[kind];
}
