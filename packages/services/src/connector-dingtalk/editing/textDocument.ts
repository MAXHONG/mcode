import { ConnectorError } from "@mcode/shared";
import type { EditOutline, EditPage, TextBlock } from "../../connectors/editingData.js";
import { isInconclusive } from "../failures.js";
import { type JsonObject, optionalText, requireText } from "../shape.js";
import { blockText, isTextBlock } from "./blockText.js";
import { type DocNode, isNode, nodeId, parseDocument } from "./jsonml.js";
import type { EditScope } from "./scope.js";
import { readPlaces, topBlocks } from "./textBlocks.js";

/** 平台在编辑记录里显示的来源，不影响身份和权限。 */
export const EDIT_SOURCE = { extraInfo: { agentName: "mcode" } };

/** 读文字文档。整篇一次读完，所以不会读到一半变了样。 */
export async function readBlocks(scope: EditScope): Promise<EditPage<TextBlock>> {
  const { places, unread } = readPlaces(await readDocument(scope));
  return {
    items: places.map(({ blockId, kind, spot, text, editable, mark }) => ({
      blockId,
      kind,
      spot,
      text,
      editable,
      mark,
    })),
    nextCursor: null,
    unread,
  };
}

export async function readOutline(scope: EditScope): Promise<EditOutline> {
  const fragment = await readJsonml(scope, { scope: "outline" });
  const headings = topBlocks(fragment).flatMap((node) => {
    const level = isTextBlock(node) ? Number(node.tag.slice(1)) : Number.NaN;
    const blockId = nodeId(node);
    const text = blockText(node).trim();
    return blockId && text && Number.isInteger(level) ? [{ blockId, level, text }] : [];
  });
  return { headings, grids: [] };
}

export function readDocument(scope: EditScope): Promise<DocNode> {
  return readJsonml(scope, {});
}

/** 某个历史版本的内容。平台遇到不存在的版本号会悄悄给最新的，所以要核对它说给的是哪一版。 */
export async function readVersion(scope: EditScope, version: number): Promise<DocNode> {
  const body = await scope.read("doc", "get_document_content", {
    nodeId: scope.nodeId,
    format: "jsonml",
    historyVersion: version,
  });
  if (body.historyVersion !== version) throw new ConnectorError("not-found");
  return parseDocument(requireText(body, "jsonml"));
}

/** 最外层的一块；没有了时为 null。只读这一块读不出来时改读整篇，不能把“读不出”当成“没有了”。 */
export async function readTopBlock(scope: EditScope, blockId: string): Promise<DocNode | null> {
  const find = (root: DocNode) => topBlocks(root).find((node) => nodeId(node) === blockId) ?? null;
  try {
    const found = find(
      await readJsonml(scope, { scope: "range", startBlockId: blockId, endBlockId: blockId }),
    );
    if (found) return found;
  } catch (error) {
    scope.signal.throwIfAborted();
    if (!isInconclusive(error)) throw error;
  }
  return find(await readDocument(scope));
}

async function readJsonml(scope: EditScope, filter: JsonObject): Promise<DocNode> {
  const body = await scope.read("doc", "get_document_content", {
    nodeId: scope.nodeId,
    format: "jsonml",
    ...filter,
  });
  const text = optionalText(body, "jsonml");
  if (text === null) throw new ConnectorError("platform-changed");
  const root = parseDocument(text);
  const expected = "scope" in filter ? "fragment" : "root";
  if (root.tag !== expected || !root.children.every(isNode))
    throw new ConnectorError("platform-changed");
  return root;
}
