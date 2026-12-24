import { ConnectorError } from "@mcode/shared";
import type {
  EditChange,
  EditPlaceNow,
  EditStepPlace,
  PreparedChange,
} from "#src/connectors/editingData.js";
import { BLOCK } from "../docxBlocks.js";
import { fieldsOf, listOf, textOf } from "../payload.js";
import { readDocx, type DocxDocument, type DocxText } from "./docxDocument.js";
import { contentMark, runOf } from "./docxElements.js";
import {
  insertSteps,
  removeSteps,
  sameContent,
  type InsertRequest,
  type NewBlock,
  type Removal,
} from "./docxPlans.js";
import {
  prepared,
  skipPlace,
  WHOLE_DOCUMENT,
  type EditOperation,
  type EditTarget,
} from "./operation.js";

type InsertText = Extract<EditChange, { action: "insert-text" }>;

export async function prepareInsert(
  target: EditTarget,
  { after, items }: InsertText,
): Promise<PreparedChange> {
  const document = await readDocx(target);
  const anchor = after ? document.texts.get(after.blockId) : undefined;
  const spot = anchor?.item.spot ?? WHOLE_DOCUMENT;
  const reason = after && (anchor ? changed(anchor, after.seen) : "gone");
  if (reason) {
    const place = { spot, columnId: null };
    return prepared(
      [],
      items.map((_, item) => skipPlace(item, place, reason)),
    );
  }
  const place = {
    parent: anchor?.block.parent ?? document.root,
    anchor: anchor ? { block: anchor.block.id, mark: anchor.item.mark } : null,
  };
  const added = items.map((one, item) => ({
    block: blockFor(one),
    place: {
      item,
      columnId: null,
      spot,
      place: null,
      before: null,
      after: one.text,
      restore: null,
      undoable: !target.closed.has("docx-delete"),
    } satisfies EditStepPlace,
  }));
  return prepared(insertSteps(document, place, added));
}

function changed({ item }: DocxText, seen: string) {
  return item.mark === seen ? null : ("changed-by-others" as const);
}

function blockFor({ kind, level = 1, text }: InsertText["items"][number]): NewBlock {
  const elements = [runOf(text)];
  switch (kind) {
    case "heading":
      return { type: BLOCK.heading1 + level - 1, field: `heading${level}`, elements };
    case "list":
      return { type: BLOCK.bullet, field: "bullet", elements };
    case "paragraph":
      return { type: BLOCK.text, field: "text", elements };
  }
}

export const docxInsertStep: EditOperation<InsertRequest> = {
  async ready(target, { parent, anchor, blocks, token }) {
    const { blocks: now, texts, revision } = await readDocx(target);
    const siblings = now.get(parent)?.children;
    const at = anchor && siblings ? siblings.indexOf(anchor.block) : -1;
    const lost = anchor !== null && at < 0;
    const edited = anchor?.mark && texts.get(anchor.block)?.item.mark !== anchor.mark;
    if (!siblings || lost || edited) throw new ConnectorError("conflict");
    return {
      ids: { block: parent },
      query: { document_revision_id: revision, client_token: token, user_id_type: "open_id" },
      body: {
        index: at + 1,
        children: blocks.map(({ type, field, elements, style }) => ({
          block_type: type,
          [field]: { elements, ...(style ? { style } : {}) },
        })),
      },
    };
  },

  receiptOf(data, { blocks }) {
    const ids = listOf(data.children).map((child) => textOf(fieldsOf(child).block_id));
    return ids.length === blocks.length ? ids.join(",") : null;
  },

  async check(target, request, step) {
    const document = await readDocx(target);
    const found = insertedIn(document, request, step.receipt);
    const ids = found.length === 1 ? found[0]! : null;
    const places = step.places.map(({ item }): EditPlaceNow => {
      if (!ids) return { state: found.length === 0 ? "as-before" : "unclear" };
      const index = request.items.indexOf(item);
      const blockId = ids[index]!;
      const now = document.texts.get(blockId);
      if (!now) return { state: "gone" };
      const { text, mark } = now.item;
      if (mark !== contentMark(request.blocks[index]!.elements))
        return { state: "different", shown: text };
      return { state: "as-written", shown: text, place: { kind: "block", blockId }, mark };
    });
    return { places, receipt: ids?.join(",") ?? null };
  },

  async undo(target, request, step) {
    const document = await readDocx(target);
    const found = insertedIn(document, request, step.receipt);
    const removals: Removal[] = [];
    const skipped = step.places.flatMap((place, item) => {
      if (found.length > 1) return [skipPlace(item, place, "changed-by-others")];
      const index = request.items.indexOf(place.item);
      const now = document.texts.get(found[0]?.[index] ?? "");
      if (!now) return [skipPlace(item, place, "gone")];
      if (now.item.mark !== contentMark(request.blocks[index]!.elements))
        return [skipPlace(item, place, "changed-by-others")];
      removals.push({ item, block: now.block.id });
      return [];
    });
    const removed = removeSteps(document, removals);
    return prepared(removed.steps, [...skipped, ...removed.skipped]);
  },
};

/** 自己插进去的是哪几块。没有回执时，在同一层里找连着的、内容完全一样的，可能找到不止一份。 */
function insertedIn(
  { blocks: now, texts }: DocxDocument,
  { parent, blocks, existing }: InsertRequest,
  receipt: string | null,
): string[][] {
  if (receipt !== null) return [receipt.split(",")];
  const known = new Set(existing);
  const siblings = now.get(parent)?.children ?? [];
  return siblings.flatMap((_, start) => {
    const ids = siblings.slice(start, start + blocks.length);
    const same =
      ids.length === blocks.length &&
      ids.every((id, i) => !known.has(id) && sameContent(texts.get(id), blocks[i]!));
    return same ? [ids] : [];
  });
}
