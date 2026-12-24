import { z } from "zod";
import type { EditStep, EditStepPlace } from "../../connectors/editingData.js";
import { blockText, isUnreadable } from "./blockText.js";
import { anyNode, digestOf, type DocNode, nodeId, toJsonml } from "./jsonml.js";
import { chunk } from "./plan.js";
import { encodeRequest } from "./scope.js";

/**
 * 整段整段地加和删。退回“加”就是删，退回“删”就是加，所以两边怎么拆成步骤放在一起。
 */

/** 插入段落；删掉的段落重建时也用它。平台没有去重，绝不重发。 */
export const TEXT_INSERT = "text.insert";

const anchorSchema = z.discriminatedUnion("where", [
  z.object({ where: z.literal("start") }),
  z.object({
    where: z.enum(["after", "before"]),
    blockId: z.string(),
    /** 重建时不要求旁边那一段没变过，为 null。 */
    digest: z.string().nullable(),
  }),
]);
export type Anchor = z.infer<typeof anchorSchema>;

export const insertSchema = z.object({
  anchor: anchorSchema,
  /** 平台一般会换成自己的编号，所以还要靠文字来认。 */
  nodes: z.array(
    z.object({ item: z.number(), node: z.array(z.unknown()), tag: z.string(), text: z.string() }),
  ),
  /** 插入之前，文档里已经有几处一模一样的。 */
  existing: z.number(),
});
export type InsertRequest = z.infer<typeof insertSchema>;
export type InsertedNode = InsertRequest["nodes"][number];

/** 删掉整段。按编号删，不会删到旁边的。 */
export const TEXT_REMOVE = "text.remove";

/** 旁边有一块，但平台没有给它编号：和“旁边没有了”是两回事。 */
const UNNAMED = "?";

/** 平台规定一次最多删这么多块。 */
const BLOCKS_PER_CALL = 50;

export const removeSchema = z.object({
  blocks: z.array(
    z.object({
      item: z.number(),
      id: z.string(),
      digest: z.string(),
      /** 删之前，前后各是哪一块；重建时靠它找回位置。 */
      previous: z.string().nullable(),
      next: z.string().nullable(),
    }),
  ),
});
export type RemoveRequest = z.infer<typeof removeSchema>;

/** 要加或要删的一段，对回原来改动里的第几处。 */
export interface BlockEntry {
  item: number;
  node: DocNode;
  spot: EditStepPlace["spot"];
}

export function insertStep(
  tops: readonly DocNode[],
  anchor: Anchor,
  entries: readonly BlockEntry[],
  undoable: boolean,
): EditStep {
  const nodes = entries.map(({ item, node }) => ({
    item,
    node: toJsonml(node),
    tag: node.tag,
    text: blockText(node),
  }));
  const request: InsertRequest = { anchor, nodes, existing: runsOf(tops, nodes).length };
  return {
    request: encodeRequest(TEXT_INSERT, request),
    grant: "edit",
    resend: "never",
    places: nodes.map(({ item, text }, index) => ({
      item,
      columnId: null,
      spot: entries[index]!.spot,
      place: null,
      before: null,
      after: text,
      restore: null,
      undoable,
    })),
  };
}

/** 文档里哪些位置开始，接连几段的样子和要插的一样。 */
export function runsOf(
  tops: readonly DocNode[],
  nodes: ReadonlyArray<Pick<InsertedNode, "tag" | "text">>,
): number[] {
  const starts: number[] = [];
  for (let start = 0; start + nodes.length <= tops.length; start++) {
    const same = nodes.every(({ tag, text }, offset) => {
      const node = tops[start + offset]!;
      return node.tag === tag && blockText(node) === text;
    });
    if (same) starts.push(start);
  }
  return starts;
}

/** 里面有图片、附件、卡片时重建不出来：内容在别处，这里只有一个地址。 */
function canRebuild(node: DocNode): boolean {
  return !anyNode(
    node,
    (inner) => isUnreadable(inner) || inner.tag === "refblock" || inner.tag.startsWith("cangjie-"),
  );
}

export function removalSteps(
  tops: readonly DocNode[],
  entries: readonly BlockEntry[],
  undoable: boolean,
): EditStep[] {
  const positions = new Map(tops.map((node, index) => [node, index]));
  const ordered = entries.toSorted(
    (left, right) => positions.get(left.node)! - positions.get(right.node)!,
  );
  const idAt = (index: number) => (tops[index] ? (nodeId(tops[index]) ?? UNNAMED) : null);
  return chunk(ordered, BLOCKS_PER_CALL).map((blocks) => {
    const request: RemoveRequest = {
      blocks: blocks.map(({ item, node }) => ({
        item,
        id: nodeId(node)!,
        digest: digestOf(node),
        previous: idAt(positions.get(node)! - 1),
        next: idAt(positions.get(node)! + 1),
      })),
    };
    return {
      request: encodeRequest(TEXT_REMOVE, request),
      grant: "edit",
      // 按编号删，再删一次也只是找不到；但用户可能刚好把它撤销回来，不替他再删一次。
      resend: "never",
      places: blocks.map(({ item, node, spot }) => ({
        item,
        columnId: null,
        spot,
        place: { kind: "block", blockId: nodeId(node)! },
        before: blockText(node),
        after: null,
        restore: undoable ? JSON.stringify(toJsonml(node)) : null,
        undoable: undoable && canRebuild(node),
      })),
    };
  });
}
