import { ConnectorError } from "@mcode/shared";
import type {
  EditChange,
  EditPlaceNow,
  EditStep,
  PreparedChange,
  SkippedPlace,
} from "../../connectors/editingData.js";
import { blockText } from "./blockText.js";
import { digestOf, type DocNode, nodeId, parseNode, withNewIds } from "./jsonml.js";
import { EVERYWHERE, prepared, preparedRemoval, skip, skipPlace } from "./plan.js";
import { defineStep, type EditScope, toApplied } from "./scope.js";
import { readPlaces, topBlocks } from "./textBlocks.js";
import { EDIT_SOURCE, readDocument } from "./textDocument.js";
import {
  type BlockEntry,
  insertStep,
  removalSteps,
  type RemoveRequest,
  removeSchema,
} from "./textStructure.js";

type Remove = Extract<EditChange, { action: "remove" }>;

export async function prepareRemoveText(
  scope: EditScope,
  { items }: Remove,
): Promise<PreparedChange> {
  const root = await readDocument(scope);
  const byId = new Map(readPlaces(root).places.map((place) => [place.blockId, place]));
  const skipped: SkippedPlace[] = [];
  const found = new Map<DocNode, BlockEntry>();
  for (const [item, { place: wanted, seen }] of items.entries()) {
    if (wanted.kind !== "block") throw new ConnectorError("invalid-request");
    const place = byId.get(wanted.blockId);
    if (!place) skipped.push(skip(item, EVERYWHERE, "gone"));
    else if (place.mark !== seen) skipped.push(skip(item, place.spot, "changed-by-others"));
    // 表格的一格、分栏里面的不能单独删。
    else if (place.node !== place.top || nodeId(place.top) === null)
      skipped.push(skip(item, place.spot, "read-only"));
    else if (found.has(place.top)) skipped.push(skip(item, place.spot, "unchanged"));
    else found.set(place.top, { item, node: place.top, spot: place.spot });
  }
  const steps = removalSteps(topBlocks(root), [...found.values()], true);
  // 段落连样式一起重建，只是换了新的编号，原来挂在上面的评论和指向它的链接接不回来。
  return preparedRemoval(steps, skipped, ["comments", "references"]);
}

export const textRemove = defineStep(removeSchema, {
  async apply(scope, { blocks }, send) {
    const now = byIdOf(topBlocks(await readDocument(scope)));
    for (const { id, digest } of blocks) {
      const node = now.get(id);
      if (!node || digestOf(node) !== digest) throw new ConnectorError("conflict");
    }
    return toApplied(
      await send("doc", "delete_document_block", {
        nodeId: scope.nodeId,
        blockId: blocks.map(({ id }) => id).join(","),
        ...EDIT_SOURCE,
      }),
    );
  },

  async check(scope, { blocks }, { places }) {
    const now = byIdOf(topBlocks(await readDocument(scope)));
    return {
      places: places.map(({ item }): EditPlaceNow => {
        const block = blocks.find((candidate) => candidate.item === item);
        if (!block) return { state: "unclear" };
        const node = now.get(block.id);
        if (!node) return { state: "as-written", shown: "", place: null, mark: null };
        return digestOf(node) === block.digest
          ? { state: "as-before" }
          : { state: "different", shown: blockText(node) };
      }),
      receipt: null,
    };
  },

  async undo(scope, { blocks }, { places }) {
    const tops = topBlocks(await readDocument(scope));
    const now = byIdOf(tops);
    const skipped: SkippedPlace[] = [];
    const runs: Array<Array<{ index: number; block: RemoveRequest["blocks"][number] }>> = [];
    for (const [index, place] of places.entries()) {
      const block = blocks.find((candidate) => candidate.item === place.item);
      if (!block || !place.undoable || place.restore === null)
        skipped.push(skipPlace(index, place, "not-undoable"));
      else if (now.has(block.id)) skipped.push(skipPlace(index, place, "unchanged"));
      else if (runs.at(-1)?.at(-1)?.block.id === block.previous)
        runs.at(-1)!.push({ index, block });
      else runs.push([{ index, block }]);
    }
    const steps: EditStep[] = [];
    for (const run of runs) {
      const anchor = anchorOf(blocks, run[0]!.block, run.at(-1)!.block, now);
      if (anchor) {
        const entries = run.map(({ index }) => ({
          item: index,
          node: withNewIds(parseNode(JSON.parse(places[index]!.restore!))),
          spot: places[index]!.spot,
        }));
        steps.push(insertStep(tops, anchor, entries, false));
      } else for (const { index } of run) skipped.push(skipPlace(index, places[index]!, "gone"));
    }
    return prepared(steps, skipped);
  },
});

const byIdOf = (tops: readonly DocNode[]) =>
  new Map(tops.flatMap((node) => (nodeId(node) === null ? [] : [[nodeId(node)!, node]])));

/** 接在前面还在的那一段后面；前面都没有了就放在后面那一段之前；两边都找不到时不猜。 */
function anchorOf(
  blocks: RemoveRequest["blocks"],
  first: RemoveRequest["blocks"][number],
  last: RemoveRequest["blocks"][number],
  now: ReadonlyMap<string, DocNode>,
) {
  const removed = new Map(blocks.map((block) => [block.id, block]));
  const nearest = (from: string | null, side: "previous" | "next") => {
    let id = from;
    while (id !== null && !now.has(id)) id = removed.get(id)?.[side] ?? null;
    return id;
  };
  const previous = nearest(first.previous, "previous");
  if (previous !== null) return { where: "after" as const, blockId: previous, digest: null };
  const next = nearest(last.next, "next");
  if (next !== null) return { where: "before" as const, blockId: next, digest: null };
  return first.previous === null ? { where: "start" as const } : null;
}
