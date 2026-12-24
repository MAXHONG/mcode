import { ConnectorError } from "@mcode/shared";
import { z } from "zod";
import type {
  EditChange,
  EditPlaceNow,
  EditStep,
  EditStepPlace,
  PreparedChange,
  SentStep,
  SkippedPlace,
} from "../../connectors/editingData.js";
import { blockText, changeText, cleanInput, type TextChange } from "./blockText.js";
import {
  digestOf,
  type DocNode,
  nodeId,
  parseNode,
  toJsonml,
  withCurrentSources,
} from "./jsonml.js";
import { EVERYWHERE, notUndoable, prepared, skip, skipPlace } from "./plan.js";
import { defineStep, type EditScope, encodeRequest, toApplied } from "./scope.js";
import { decodeBlockId, partOf, readPlaces, type TextPlace, withPart } from "./textBlocks.js";
import { EDIT_SOURCE, readDocument, readTopBlock } from "./textDocument.js";

/** 改段落和表格里一格的文字。平台只能整块替换，所以同一个最外层的块里的几处放在一步。 */
export const TEXT_UPDATE = "text.update";

const changeSchema = z.object({
  /** 对回 EditStepPlace.item。 */
  item: z.number(),
  start: z.number(),
  end: z.number(),
  text: z.string(),
});
const partSchema = z.object({
  /** 整块时为 null，表格里的一格时是它的编号。 */
  inner: z.string().nullable(),
  /** 平时为 null，在现在的内容上改；退回时是要写回去的原样。 */
  from: z.array(z.unknown()).nullable(),
  changes: z.array(changeSchema),
  before: z.string(),
  text: z.string(),
});
const updateSchema = z.object({
  blockId: z.string(),
  digest: z.string(),
  parts: z.array(partSchema),
});
type UpdateRequest = z.infer<typeof updateSchema>;
type Part = z.infer<typeof partSchema>;
type PartChange = z.infer<typeof changeSchema>;

type SetText = Extract<EditChange, { action: "set-text" }>;

export async function prepareSetText(
  scope: EditScope,
  { items }: SetText,
): Promise<PreparedChange> {
  const { places } = readPlaces(await readDocument(scope));
  const byId = new Map(places.map((place) => [place.blockId, place]));
  const skipped: SkippedPlace[] = [];
  const blocks = new Map<DocNode, Map<TextPlace, PartChange[]>>();
  for (const [item, wanted] of items.entries()) {
    const place = byId.get(wanted.blockId);
    if (!place) {
      skipped.push(skip(item, EVERYWHERE, "gone"));
      continue;
    }
    const parts = blocks.get(place.top) ?? new Map<TextPlace, PartChange[]>();
    const planned = parts.get(place) ?? [];
    const change = planChange(place, wanted, planned);
    if (typeof change === "string") {
      skipped.push(skip(item, place.spot, change));
      continue;
    }
    blocks.set(place.top, parts.set(place, [...planned, { item, ...change }]));
  }
  return prepared(
    [...blocks].map(([top, parts]) => updateStep(top, parts)),
    skipped,
  );
}

function planChange(
  place: TextPlace,
  { seen, find, text: raw }: SetText["items"][number],
  planned: readonly TextChange[],
): TextChange | SkippedPlace["reason"] {
  const text = cleanInput(raw);
  if (find === null && place.text === text) return "unchanged";
  if (place.mark !== seen) return "changed-by-others";
  if (!place.editable) return "read-only";
  const at = find === null ? 0 : place.text.indexOf(find);
  // 没有或出现好几次，都说不清要换的是哪一处。
  if (find === "" || at === -1 || (find !== null && place.text.lastIndexOf(find) !== at))
    return "invalid-value";
  const change = { start: at, end: find === null ? place.text.length : at + find.length, text };
  const overlaps = planned.some(
    ({ start, end }) => find === null || (start < change.end && end > change.start),
  );
  if (overlaps) return "invalid-value";
  if (place.text.slice(change.start, change.end) === text) return "unchanged";
  return changeText(place.node, [change]) ? change : "read-only";
}

function updateStep(top: DocNode, planned: ReadonlyMap<TextPlace, PartChange[]>): EditStep {
  const parts: Part[] = [];
  const places: EditStepPlace[] = [];
  for (const [place, changes] of planned) {
    const { inner } = decodeBlockId(place.blockId);
    parts.push({
      inner,
      from: null,
      changes,
      before: place.mark,
      text: textAfter(place.node, changes),
    });
    for (const change of changes) {
      places.push({
        item: change.item,
        columnId: null,
        spot: place.spot,
        place: { kind: "block", blockId: place.blockId },
        before: place.text,
        after: textAfter(place.node, [change]),
        restore: JSON.stringify(toJsonml(place.node)),
        undoable: true,
      });
    }
  }
  return stepOf({ blockId: nodeId(top) ?? "", digest: digestOf(top), parts }, places);
}

function stepOf(request: UpdateRequest, places: EditStepPlace[]): EditStep {
  return {
    request: encodeRequest(TEXT_UPDATE, request),
    grant: "edit",
    resend: "same-result",
    places,
  };
}

function textAfter(node: DocNode, changes: readonly TextChange[]): string {
  const changed = changeText(node, changes);
  if (!changed) throw new ConnectorError("internal");
  return blockText(changed);
}

export const textUpdate = defineStep(updateSchema, {
  async apply(scope, request, send) {
    const top = await readTopBlock(scope, request.blockId);
    if (!top || digestOf(top) !== request.digest) throw new ConnectorError("conflict");
    const jsonml = JSON.stringify(toJsonml(rebuild(top, request.parts)));
    return toApplied(
      await send("doc", "update_document_block", {
        nodeId: scope.nodeId,
        blockId: request.blockId,
        format: "jsonml",
        jsonml,
        ...EDIT_SOURCE,
      }),
    );
  },

  async check(scope, request, { places }) {
    const top = await readTopBlock(scope, request.blockId);
    return {
      places: places.map(({ place }) => stateOf(top, request.parts, innerOf(place))),
      receipt: null,
    };
  },

  async undo(scope, request, step) {
    if (request.parts.some(({ from }) => from !== null)) return notUndoable(step.places);
    const top = await readTopBlock(scope, request.blockId);
    const skipped: SkippedPlace[] = [];
    const parts: Part[] = [];
    const places: EditStepPlace[] = [];
    for (const part of request.parts) {
      const wanted = [...step.places.entries()].filter(
        ([, { place }]) => innerOf(place) === part.inner,
      );
      const now = top && partOf(top, part.inner);
      const [first] = wanted;
      if (!first) continue;
      const restore = now && first[1].restore;
      const original = restore ? parseNode(JSON.parse(restore)) : null;
      const applied = now && original && changesInPlace(now, original, part.changes, first[1].mark);
      const undone = new Set<number>();
      for (const [index, place] of wanted) {
        if (!now) skipped.push(skipPlace(index, place, "gone"));
        else if (!original) skipped.push(skipPlace(index, place, "not-undoable"));
        else if (!applied) skipped.push(skipPlace(index, place, "changed-by-others"));
        else if (!applied.some(({ item }) => item === place.item))
          skipped.push(skipPlace(index, place, "unchanged"));
        else undone.add(index);
      }
      if (!now || !original || !applied || undone.size === 0) continue;
      const items = new Set([...undone].map((index) => step.places[index]!.item));
      const kept = applied.filter(({ item }) => !items.has(item));
      const text = textAfter(original, kept);
      parts.push({
        inner: part.inner,
        from: toJsonml(original),
        changes: kept,
        before: digestOf(now),
        text,
      });
      for (const index of undone) {
        const { spot, place } = step.places[index]!;
        places.push({
          item: index,
          columnId: null,
          spot,
          place,
          before: blockText(now),
          after: text,
          restore: null,
          undoable: false,
        });
      }
    }
    if (!top || parts.length === 0) return prepared([], skipped);
    const { blockId } = request;
    return prepared([stepOf({ blockId, digest: digestOf(top), parts }, places)], skipped);
  },
});

const innerOf = (place: SentStep["places"][number]["place"]) =>
  place?.kind === "block" ? decodeBlockId(place.blockId).inner : null;

function rebuild(top: DocNode, parts: readonly Part[]): DocNode {
  let next = top;
  for (const { inner, from, changes } of parts) {
    const now = partOf(next, inner);
    const base = now && from ? withCurrentSources(parseNode(from), now) : now;
    const changed = base && changeText(base, changes);
    if (!changed) throw new ConnectorError("conflict");
    next = withPart(next, inner, changed);
  }
  return next;
}

function stateOf(top: DocNode | null, parts: readonly Part[], inner: string | null): EditPlaceNow {
  const part = parts.find((candidate) => candidate.inner === inner);
  const now = top && partOf(top, inner);
  if (!part || !now) return { state: "gone" };
  const shown = blockText(now);
  const mark = digestOf(now);
  if (shown === part.text) return { state: "as-written", shown, place: null, mark };
  return mark === part.before ? { state: "as-before" } : { state: "different", shown };
}

/** 一段里最多几处改动时，逐种组合去认。再多的只认“全在”。 */
const MAX_COMBINED = 8;

/**
 * 现在的内容里还留着我们的哪几处改动；认不出来说明别人又改过，返回 null。同一段里的几处可以分几次
 * 退回，所以剩下的不一定是全部。
 */
function changesInPlace(
  now: DocNode,
  original: DocNode,
  changes: readonly PartChange[],
  mark: string | null,
): PartChange[] | null {
  const digest = digestOf(now);
  if (mark === digest) return [...changes];
  const text = blockText(now);
  for (const subset of subsetsOf(changes)) {
    const expected = changeText(original, subset);
    if (!expected) continue;
    // 没有核对过的只有文字可以比；核对过的连样式也要一样，否则会盖掉别人改的样式。
    if (mark === null ? blockText(expected) === text : digestOf(expected) === digest) return subset;
  }
  return null;
}

function subsetsOf<T>(items: readonly T[]): T[][] {
  if (items.length > MAX_COMBINED) return [[...items], []];
  return Array.from({ length: 2 ** items.length }, (_, index) => {
    const mask = 2 ** items.length - 1 - index;
    return items.filter((__, position) => mask & (1 << position));
  });
}
