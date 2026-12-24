import { ConnectorError, type EditSkipReason } from "@mcode/shared";
import type {
  EditChange,
  EditPlaceNow,
  EditStepPlace,
  PreparedChange,
  SentStep,
  SkippedPlace,
} from "#src/connectors/editingData.js";
import { settledRemoval } from "#src/connectors/driverKit.js";
import { readDocx, type DocxDocument, type DocxText } from "./docxDocument.js";
import {
  blockOf,
  insertSteps,
  insideOf,
  removeSteps,
  sameContent,
  type InsertPlace,
  type NewBlock,
  type Removal,
  type RemoveRequest,
} from "./docxPlans.js";
import {
  prepared,
  preparedRemoval,
  skipAll,
  skipPlace,
  WHOLE_DOCUMENT,
  type EditOperation,
  type EditTarget,
} from "./operation.js";

type Remove = Extract<EditChange, { action: "remove" }>;

export async function prepareBlockRemoval(
  target: EditTarget,
  { items }: Remove,
): Promise<PreparedChange> {
  const document = await readDocx(target);
  const removals: Removal[] = [];
  const skipped: SkippedPlace[] = [];
  for (const [item, { place, seen }] of items.entries()) {
    if (place.kind !== "block") throw new ConnectorError("invalid-request");
    const now = document.texts.get(place.blockId);
    const reason = reasonToSkip(now, seen);
    if (reason) {
      const spot = now?.item.spot ?? WHOLE_DOCUMENT;
      skipped.push(skipPlace(item, { spot, columnId: null }, reason));
    } else {
      removals.push({ item, block: place.blockId });
    }
  }
  const removed = removeSteps(document, removals);
  // 重建的是新的一块：文字和样式都在，挂在上面的评论和指向它的链接接不回来。
  return preparedRemoval(
    removed.steps,
    [...skipped, ...removed.skipped],
    ["comments", "references"],
  );
}

function reasonToSkip(now: DocxText | undefined, seen: string): EditSkipReason | null {
  if (!now) return "gone";
  if (!now.item.editable) return "read-only";
  return now.item.mark === seen ? null : "changed-by-others";
}

export const docxRemoveStep: EditOperation<RemoveRequest> = {
  async ready(target, { parent, blocks, marks, token }) {
    const { blocks: now, texts, revision } = await readDocx(target);
    const siblings = now.get(parent)?.children ?? [];
    const start = siblings.indexOf(blocks[0]!);
    const together = blocks.every((id, i) => siblings[start + i] === id);
    const inside = blocks.flatMap((id) => [id, ...insideOf(now, id)]);
    const same =
      inside.length === Object.keys(marks).length &&
      inside.every((id) => texts.get(id)?.item.mark === marks[id]);
    if (start < 0 || !together || !same) throw new ConnectorError("conflict");
    return {
      ids: { block: parent },
      query: { document_revision_id: revision, client_token: token },
      body: { start_index: start, end_index: start + blocks.length },
    };
  },

  /** 平台说删了，见 sheetRemoveStep：这里也是按位置删的。 */
  receiptOf: () => "removed",

  async check(target, { before, after, marks }, { places: sent, receipt }) {
    const look = async () => {
      const { blocks, texts } = await readDocx(target);
      const missing = [...before, ...after].some((id) => !blocks.has(id));
      const partly = sent.some(({ place }) => !blocks.has(blockOf(place)));
      return sent.map(({ place }): EditPlaceNow => {
        // 旁边的也少了，说明可能删错了位置。
        if (missing) return { state: "unclear" };
        const now = texts.get(blockOf(place));
        if (!now) return { state: "as-written", shown: "", place: null, mark: null };
        if (partly) return { state: "unclear" };
        const { text, mark } = now.item;
        return mark === marks[now.block.id]
          ? { state: "as-before" }
          : { state: "different", shown: text };
      });
    };
    return { places: await settledRemoval(receipt !== null, target.wait, look), receipt };
  },

  async undo(target, request, step) {
    const document = await readDocx(target);
    const skipped: SkippedPlace[] = [];
    const back: Array<{ block: NewBlock; place: EditStepPlace }> = [];
    for (const [item, place] of step.places.entries()) {
      if (document.blocks.has(blockOf(place.place))) {
        skipped.push(skipPlace(item, place, "unchanged"));
      } else if (place.restore === null) {
        skipped.push(skipPlace(item, place, "not-undoable"));
      } else {
        const { spot, before } = place;
        back.push({
          block: JSON.parse(place.restore) as NewBlock,
          place: {
            item,
            columnId: null,
            spot,
            place: null,
            before: null,
            after: before,
            restore: null,
            undoable: false,
          },
        });
      }
    }
    if (back.length === 0) return prepared([], skipped);
    const place = placeOf(document, request);
    if (!place) return skipAll(step, "gone");
    if (isBack(document, place, request, back, step.places)) {
      const again = back.map(({ place: { item } }) =>
        skipPlace(item, step.places[item]!, "unchanged"),
      );
      return prepared([], [...skipped, ...again]);
    }
    return prepared(insertSteps(document, place, back), skipped);
  },
};

/**
 * 重建的块是新的编号：同一个位置上已经有一样的内容，就是以前退回过，再插会变成两份。原来就挨着的几段可能本来
 * 就一样，它们不算，一样的段数也要比删完时多。
 */
function isBack(
  { blocks, texts }: DocxDocument,
  { parent, anchor }: InsertPlace,
  { blocks: removed, before, after, left }: RemoveRequest,
  back: ReadonlyArray<{ block: NewBlock; place: EditStepPlace }>,
  places: SentStep["places"],
): boolean {
  const siblings = blocks.get(parent)?.children ?? [];
  const from = anchor ? siblings.indexOf(anchor.block) + 1 : 0;
  const known = new Set([...before, ...after]);
  return back.every(({ block, place }, index) => {
    const there = siblings[from + index];
    if (there === undefined || known.has(there) || !sameContent(texts.get(there), block))
      return false;
    const alike = siblings.filter((id) => sameContent(texts.get(id), block)).length;
    return alike > left[removed.indexOf(blockOf(places[place.item]!.place))]!;
  });
}

/** 原来在哪几块之间，就放回哪里；旁边的也不在了就放在这一层的最后。 */
function placeOf(
  { blocks, texts }: DocxDocument,
  { parent, before, after }: RemoveRequest,
): InsertPlace | null {
  const siblings = blocks.get(parent)?.children;
  if (!siblings) return null;
  const behind = (id: string | undefined): InsertPlace["anchor"] =>
    id === undefined ? null : { block: id, mark: texts.get(id)?.item.mark ?? null };
  const previous = before.find((id) => siblings.includes(id));
  if (previous !== undefined) return { parent, anchor: behind(previous) };
  if (before.length === 0) return { parent, anchor: null };
  const next = after.find((id) => siblings.includes(id));
  const last = next === undefined ? siblings.at(-1) : siblings[siblings.indexOf(next) - 1];
  return { parent, anchor: behind(last) };
}
