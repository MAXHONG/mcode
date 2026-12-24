import { randomUUID } from "node:crypto";
import { ConnectorError, type EditSpot } from "@mcode/shared";
import type { EditStep, EditStepPlace, SkippedPlace } from "#src/connectors/editingData.js";
import { BLOCK, textFieldOf, type DocxBlock } from "../docxBlocks.js";
import { fieldsOf, type Fields } from "../payload.js";
import type { DocxDocument, DocxText } from "./docxDocument.js";
import { commentIdsOf, contentMark, toWrite } from "./docxElements.js";
import { chunks, skipPlace, stepOf } from "./operation.js";

/** 新建一块要交给平台的内容。 */
export interface NewBlock {
  type: number;
  field: string;
  elements: Fields[];
  /** 整块的样式：对齐、待办有没有打勾、代码的语言。只有重建时才有。 */
  style?: Fields;
}

export interface InsertRequest {
  parent: string;
  /** 插在它后面；null 是这一层的最前面。 */
  anchor: { block: string; mark: string | null } | null;
  blocks: NewBlock[];
  /** 每一块对应的是哪一处（EditStepPlace.item）。 */
  items: number[];
  /** 这一层里原来就写着同样内容的块，核对时不能认成自己插的。 */
  existing: string[];
  token: string;
}

export interface RemoveRequest {
  parent: string;
  /** 直接删掉的几块，在 parent 里是连着的；marks 是它们和里面每一块的摘要。 */
  blocks: string[];
  marks: Record<string, string>;
  /** 紧挨着的前后各几块，从近到远；删错位置时少掉的就是它们，重建时也靠它们找位置。 */
  before: string[];
  after: string[];
  /** 删掉之后，这一层里应该还剩几块和 blocks 里的每一块一模一样。 */
  left: number[];
  token: string;
}

/** 平台一次最多新建 50 块。 */
const INSERT_BATCH = 50;
/** 删到发出之间就算有人插了几段，也不会差出这么远。 */
const NEIGHBORS = 40;

const FIELDS: ReadonlyMap<number, string> = new Map([
  [BLOCK.text, "text"],
  ...Array.from({ length: 9 }, (_, i) => [BLOCK.heading1 + i, `heading${i + 1}`] as const),
  [BLOCK.bullet, "bullet"],
  [BLOCK.ordered, "ordered"],
  [BLOCK.code, "code"],
  [BLOCK.quote, "quote"],
  [BLOCK.todo, "todo"],
]);

/** 照着原来的一块重建；平台不能新建的为 null。 */
function copyOf({ block, elements }: DocxText): NewBlock | null {
  const field = FIELDS.get(block.type);
  if (!field) return null;
  const { style } = textFieldOf(block) ?? {};
  return {
    type: block.type,
    field,
    elements: toWrite(elements, NO_COMMENTS),
    ...(style ? { style: fieldsOf(style) } : {}),
  };
}

export function sameContent(text: DocxText | undefined, block: NewBlock): boolean {
  return text?.block.type === block.type && text.item.mark === contentMark(block.elements);
}

export interface InsertPlace {
  parent: string;
  anchor: InsertRequest["anchor"];
}

/** 每一批都插在同一块后面，所以排在后面的先插。 */
export function insertSteps(
  { blocks: now, texts }: DocxDocument,
  { parent, anchor }: InsertPlace,
  added: ReadonlyArray<{ block: NewBlock; place: EditStepPlace }>,
): EditStep[] {
  const siblings = now.get(parent)?.children ?? [];
  const steps = chunks(added, INSERT_BATCH).map((part) => {
    const blocks = part.map(({ block }) => block);
    const places = part.map(({ place }) => place);
    const request: InsertRequest = {
      parent,
      anchor,
      blocks,
      items: places.map(({ item }) => item),
      existing: siblings.filter((id) => blocks.some((block) => sameContent(texts.get(id), block))),
      token: randomUUID(),
    };
    return stepOf("docx-insert", request, places);
  });
  return steps.reverse();
}

export function blockOf(place: EditStepPlace["place"]): string {
  if (place?.kind !== "block") throw new ConnectorError("invalid-request");
  return place.blockId;
}

export interface Removal {
  item: number;
  block: string;
}

/** 不能一块都不剩的容器。 */
const NEVER_EMPTY: ReadonlySet<number> = new Set([
  BLOCK.callout,
  BLOCK.gridColumn,
  BLOCK.tableCell,
  BLOCK.quoteContainer,
]);

/**
 * 每步删一段连着的，从下往上。删一块会连它里面的一起删，里面还有没列出来的就不删。
 * 只有自己没有下级的文字能原样重建。
 */
export function removeSteps(
  document: DocxDocument,
  removals: readonly Removal[],
): { steps: EditStep[]; skipped: SkippedPlace[] } {
  const { blocks, texts } = document;
  const items = new Map(removals.map(({ item, block }) => [block, item]));
  const skipped: SkippedPlace[] = [];
  const spotOf = (id: string): EditSpot => texts.get(id)!.item.spot;
  const refuse = (ids: readonly string[]) => {
    for (const id of ids) {
      const place = { spot: spotOf(id), columnId: null };
      skipped.push(skipPlace(items.get(id)!, place, "refused"));
      items.delete(id);
    }
  };

  for (const { block } of removals) {
    const inside = insideOf(blocks, block);
    if (inside.some((id) => !items.has(id)))
      refuse([block, ...inside].filter((id) => items.has(id)));
  }
  const tops = [...items.keys()].filter((id) => !items.has(blocks.get(id)!.parent ?? ""));
  for (const [parentId, group] of Map.groupBy(tops, (id) => blocks.get(id)!.parent!)) {
    const parent = blocks.get(parentId)!;
    if (NEVER_EMPTY.has(parent.type) && group.length === parent.children.length)
      refuse(group.flatMap((id) => [id, ...insideOf(blocks, id)]));
  }

  const order = [...texts.keys()];
  const runs: string[][] = [];
  for (const id of order.filter((block) => items.has(block))) {
    const { parent } = blocks.get(id)!;
    if (parent !== null && items.has(parent)) continue;
    const siblings = blocks.get(parent!)!.children;
    const last = runs.at(-1)?.at(-1);
    if (last !== undefined && siblings[siblings.indexOf(id) - 1] === last) runs.at(-1)!.push(id);
    else runs.push([id]);
  }
  const steps = runs.reverse().map((run) => {
    const parent = blocks.get(run[0]!)!.parent!;
    const siblings = blocks.get(parent)!.children;
    const [first, end] = [siblings.indexOf(run[0]!), siblings.indexOf(run.at(-1)!) + 1];
    const all = run.flatMap((id) => [id, ...insideOf(blocks, id)]);
    const request: RemoveRequest = {
      parent,
      blocks: run,
      marks: Object.fromEntries(all.map((id) => [id, texts.get(id)!.item.mark])),
      // 同一个改动里还要删的不能拿来核对，它们随后也会少掉。
      before: siblings
        .slice(0, first)
        .filter((id) => !items.has(id))
        .slice(-NEIGHBORS)
        .reverse(),
      after: siblings
        .slice(end)
        .filter((id) => !items.has(id))
        .slice(0, NEIGHBORS),
      left: run.map((id) => {
        const { block, item } = texts.get(id)!;
        return siblings.filter(
          (other) =>
            !items.has(other) &&
            texts.get(other)?.block.type === block.type &&
            texts.get(other)?.item.mark === item.mark,
        ).length;
      }),
      token: randomUUID(),
    };
    return stepOf(
      "docx-remove",
      request,
      all.map((id) => removedPlace(texts.get(id)!, items.get(id)!)),
    );
  });
  return { steps, skipped };
}

function removedPlace(text: DocxText, index: number): EditStepPlace {
  const { block, item } = text;
  const created = copyOf(text);
  const undoable = created !== null && item.editable && block.children.length === 0;
  return {
    item: index,
    columnId: null,
    spot: item.spot,
    place: { kind: "block", blockId: block.id },
    before: item.text,
    after: null,
    restore: undoable ? JSON.stringify(created) : null,
    undoable,
  };
}

const NO_COMMENTS: ReadonlySet<string> = new Set();

/** 里面的每一块，不含自己。 */
export function insideOf(blocks: ReadonlyMap<string, DocxBlock>, id: string): string[] {
  const children = blocks.get(id)?.children ?? [];
  return children.flatMap((child) => [child, ...insideOf(blocks, child)]);
}

/** 这一块上现在还有的评论。 */
export function commentsOn({ elements }: DocxText): ReadonlySet<string> {
  return new Set(elements.flatMap(commentIdsOf));
}
