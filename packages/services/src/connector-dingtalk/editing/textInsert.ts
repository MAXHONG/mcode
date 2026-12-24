import { ConnectorError } from "@mcode/shared";
import { z } from "zod";
import type {
  EditChange,
  EditPlaceNow,
  PreparedChange,
  SkippedPlace,
} from "../../connectors/editingData.js";
import { isObject, type JsonObject } from "../shape.js";
import { blockText, changeText, cleanInput, isTextBlock } from "./blockText.js";
import { anyNode, digestOf, type DocNode, newId, nodeId, parseNode, textSpan } from "./jsonml.js";
import { EVERYWHERE, prepared, skip, skipPlace } from "./plan.js";
import { defineStep, type EditScope, toApplied } from "./scope.js";
import { decodeBlockId, readPlaces, topBlocks } from "./textBlocks.js";
import { EDIT_SOURCE, readDocument, readTopBlock } from "./textDocument.js";
import {
  type Anchor,
  type BlockEntry,
  type InsertedNode,
  type InsertRequest,
  insertSchema,
  insertStep,
  removalSteps,
  runsOf,
} from "./textStructure.js";

type InsertText = Extract<EditChange, { action: "insert-text" }>;

export async function prepareInsertText(
  scope: EditScope,
  { after, items }: InsertText,
): Promise<PreparedChange> {
  const root = await readDocument(scope);
  const place = after && readPlaces(root).places.find(({ blockId }) => blockId === after.blockId);
  const all = (spot: SkippedPlace["spot"], reason: SkippedPlace["reason"]) =>
    prepared(
      [],
      items.map((_, item) => skip(item, spot, reason)),
    );
  if (after && !place) return all(EVERYWHERE, "gone");
  if (after && place && place.mark !== after.seen) return all(place.spot, "changed-by-others");
  const top = place?.top ?? null;
  const blockId = top && nodeId(top);
  if (top && blockId === null) return all(place!.spot, "read-only");
  const listAttrs = listLike(top);
  const spot = place?.spot ?? EVERYWHERE;
  const entries = items.map((wanted, item) => ({
    item,
    node: newBlock(wanted, top, listAttrs),
    spot,
  }));
  const anchor: Anchor =
    top && blockId ? { where: "after", blockId, digest: digestOf(top) } : { where: "start" };
  return prepared([insertStep(topBlocks(root), anchor, entries, true)]);
}

function newBlock(
  { kind, level = 2, text }: InsertText["items"][number],
  anchor: DocNode | null,
  list: JsonObject,
): DocNode {
  const like = kind !== "heading" && anchor && isTextBlock(anchor) && anchor.tag === "p";
  const attrs: JsonObject = {
    uuid: newId(),
    ...(like ? pick(anchor.attrs, ["jc", "ind", "spacing"]) : {}),
    ...(kind === "list" ? { list } : {}),
  };
  const tag = kind === "heading" ? `h${Math.min(Math.max(Math.trunc(level), 1), 6)}` : "p";
  const span = textSpan("");
  if (like) Object.assign((span.children[0] as DocNode).attrs, fontOf(anchor));
  const empty: DocNode = { tag, attrs, children: [span] };
  const node = changeText(empty, [{ start: 0, end: 0, text: cleanInput(text) }]);
  if (!node) throw new ConnectorError("internal");
  return node;
}

/** 字体和字号跟着前一段，免得新加的一段和上下文不一样；加粗、颜色是对那几个字的，不跟。 */
function fontOf(anchor: DocNode): JsonObject {
  let font: JsonObject = {};
  anyNode(anchor, ({ attrs }) => {
    if (attrs["data-type"] !== "leaf") return false;
    font = pick(attrs, ["fonts", "sz", "szUnit"]);
    return true;
  });
  return font;
}

function pick(source: JsonObject, keys: readonly string[]): JsonObject {
  return Object.fromEntries(
    keys.filter((key) => source[key] !== undefined).map((key) => [key, source[key]]),
  );
}

/** 接在列表后面的跟着它的编号和层级，否则新起一个项目符号列表。 */
function listLike(anchor: DocNode | null): JsonObject {
  const list = anchor?.attrs.list;
  if (!isObject(list)) return { listId: newId(), level: 0, isOrdered: false };
  const { start: _start, isChecked: _isChecked, isCanceled: _isCanceled, ...rest } = list;
  return rest.isTaskList === true ? { ...rest, isChecked: false } : rest;
}

export const textInsert = defineStep(insertSchema, {
  async apply(scope, { anchor, nodes }, send) {
    if (anchor.where !== "start") {
      const top = await readTopBlock(scope, anchor.blockId);
      if (!top || (anchor.digest !== null && digestOf(top) !== anchor.digest))
        throw new ConnectorError("conflict");
    }
    return toApplied(
      await send("doc", "insert_document_block", {
        nodeId: scope.nodeId,
        format: "jsonml",
        // 一段也要写成数组：单个节点时平台不看 index，会加到文档末尾。
        jsonml: JSON.stringify(nodes.map(({ node }) => node)),
        ...(anchor.where === "start"
          ? { index: 0 }
          : { referenceBlockId: anchor.blockId, where: anchor.where }),
        ...EDIT_SOURCE,
      }),
      ({ newBlockIds, blockId }) => {
        const ids = Array.isArray(newBlockIds) && newBlockIds.length > 0 ? newBlockIds : [blockId];
        const known =
          ids.length === nodes.length && ids.every((id) => typeof id === "string" && id);
        return known ? JSON.stringify(ids) : null;
      },
    );
  },

  async check(scope, request, { places, receipt }) {
    const tops = topBlocks(await readDocument(scope));
    const located = locate(tops, request, receipt);
    if (typeof located === "string")
      return { places: places.map(() => ({ state: located })), receipt };
    const ids = located.map((node) => node && nodeId(node));
    return {
      places: places.map(({ item }) => {
        const index = request.nodes.findIndex((candidate) => candidate.item === item);
        return stateOf(located[index] ?? null, request.nodes[index]);
      }),
      receipt: ids.every((id) => id !== null) ? JSON.stringify(ids) : receipt,
    };
  },

  async undo(scope, request, { places, receipt }) {
    const tops = topBlocks(await readDocument(scope));
    const located = locate(tops, request, receipt);
    const skipped: SkippedPlace[] = [];
    const found: BlockEntry[] = [];
    for (const [item, place] of places.entries()) {
      const index = request.nodes.findIndex((candidate) => candidate.item === place.item);
      const known = place.place?.kind === "block" ? decodeBlockId(place.place.blockId).top : null;
      const node = known
        ? tops.find((top) => nodeId(top) === known)
        : typeof located === "string"
          ? null
          : located[index];
      if (!node) {
        // 分不清哪一份是自己加的时不能删；已经不在了，就是原来的样子。
        const reason = located === "unclear" && !known ? "not-undoable" : "unchanged";
        skipped.push(skipPlace(item, place, reason));
      } else if (
        place.mark === null
          ? blockText(node) !== request.nodes[index]?.text
          : digestOf(node) !== place.mark
      ) {
        skipped.push(skipPlace(item, place, "changed-by-others"));
      } else found.push({ item, node, spot: place.spot });
    }
    return prepared(removalSteps(tops, found, false), skipped);
  },
});

function stateOf(node: DocNode | null, wanted: InsertedNode | undefined): EditPlaceNow {
  if (!node || !wanted) return { state: "gone" };
  const shown = blockText(node);
  if (shown !== wanted.text) return { state: "different", shown };
  const blockId = nodeId(node);
  if (blockId === null) return { state: "unclear" };
  return { state: "as-written", shown, place: { kind: "block", blockId }, mark: digestOf(node) };
}

/**
 * 找出自己加的那几段：先按平台给的编号，再按自己写的编号，都没有时按文字数多出来几份。
 * 正好多一份才算；多出两份，或本来就有一样的、又不在原来要插的位置，就分不清。
 */
function locate(
  tops: readonly DocNode[],
  { anchor, nodes, existing }: InsertRequest,
  receipt: string | null,
): Array<DocNode | null> | "as-before" | "unclear" {
  const byId = new Map(tops.map((node) => [nodeId(node), node]));
  const own = nodes.map(({ node }) => nodeId(parseNode(node)));
  const candidates: ReadonlyArray<ReadonlyArray<string | null>> = [
    ...(receipt ? [z.array(z.string()).parse(JSON.parse(receipt))] : []),
    own,
  ];
  for (const ids of candidates) {
    const found = ids.map((id) => (id === null ? null : (byId.get(id) ?? null)));
    if (found.some((node) => node !== null)) return found;
  }
  const runs = runsOf(tops, nodes);
  if (runs.length <= existing) return "as-before";
  if (runs.length > existing + 1) return "unclear";
  const expected = runs.find((start) => isBeside(tops, start, nodes.length, anchor));
  const start = expected ?? (existing === 0 ? runs[0] : undefined);
  return start === undefined ? "unclear" : tops.slice(start, start + nodes.length);
}

function isBeside(
  tops: readonly DocNode[],
  start: number,
  length: number,
  anchor: Anchor,
): boolean {
  if (anchor.where === "start") return start === 0;
  const beside = anchor.where === "after" ? tops[start - 1] : tops[start + length];
  return beside !== undefined && nodeId(beside) === anchor.blockId;
}
