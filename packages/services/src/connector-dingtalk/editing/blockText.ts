import { type DocChild, type DocNode, isNode, textSpan } from "./jsonml.js";
import { isObject } from "../shape.js";

/** 段落和单元格里的文字：读出来、换掉其中一段，其余的样式、提及、图片都不动。 */

/** [start, end) 是原来文字里的位置，换成 text。 */
export interface TextChange {
  start: number;
  end: number;
  text: string;
}

/**
 * 文字由这些片段依次拼成。只有 text 能改；break 是换行，可以删；edge 是单元格里两段之间的分界，删掉就是
 * 把两段并起来；fixed 是提及、表情这些不能改的，在文字里只占位置。
 */
type Piece = { start: number; text: string } & (
  | { kind: "text"; parent: DocNode; index: number; plain: boolean }
  | { kind: "break"; parent: DocNode; node: DocNode }
  | { kind: "edge"; from: DocNode; into: DocNode }
  | { kind: "fixed" }
);

const TEXT_TAGS = new Set(["p", "h1", "h2", "h3", "h4", "h5", "h6"]);
/** 里面直接放文字的行内标签，换掉文字后标签本身还在。 */
const INLINE_TAGS = new Set(["span", "a", "inlineCode", "text", "cangjie-textinline"]);
/** 这几种 span 是一个整体，里面的字不能单独改。 */
const WHOLE_SPANS = new Set(["mention", "emoji", "refer"]);

export function isTextBlock(node: DocNode): boolean {
  return TEXT_TAGS.has(node.tag);
}

/** 段落、标题的文字；单元格里有几段时用换行隔开；其余的取里面全部文字。 */
export function blockText(node: DocNode): string {
  return piecesOf(node)
    .map(({ text }) => text)
    .join("");
}

/** 段落里没有读成文字的部分有几处：图片、附件、日程。 */
export function unreadParts(node: DocNode): number {
  return node.children.reduce(
    (sum, child) => sum + (isNode(child) ? (isUnreadable(child) ? 1 : unreadParts(child)) : 0),
    0,
  );
}

const UNREADABLE_TAGS = new Set([
  "img",
  "embed",
  "card",
  "onlineVideo",
  "cangjie-voidinline",
  "cangjie-voidblock",
]);

export function isUnreadable(node: DocNode): boolean {
  return UNREADABLE_TAGS.has(node.tag);
}

/**
 * 依次换掉几段文字，返回改好的一份，原来的不动。changes 是对着原来的文字写的，不能重叠；要动到提及、
 * 表情这些不能改的部分时返回 null。
 */
export function changeText(node: DocNode, changes: readonly TextChange[]): DocNode | null {
  const copy = structuredClone(node);
  // 从后往前改，前面的位置不会变。
  let expected = blockText(node);
  const ordered = [...changes].sort((left, right) => right.start - left.start);
  for (const change of ordered) {
    const narrowed = narrow(piecesOf(copy), change);
    if (!narrowed) return null;
    for (const part of narrowed.toReversed()) replace(copy, part);
    expected = expected.slice(0, change.start) + change.text + expected.slice(change.end);
  }
  expandLines(copy);
  // 结构很怪的内容可能改不出想要的文字，宁可不改。
  return blockText(copy) === expected ? copy : null;
}

/** 换行先用文字里不会有的字符占住，全部改完再一次换成平台的换行节点。 */
const LINE = "\u0000";

export function cleanInput(text: string): string {
  // 控制字符平台不接受，也会和上面的占位冲突；制表符和换行留下。
  return text.replace(/\r\n?/gu, "\n").replace(/(?![\t\n])\p{Cc}/gu, "");
}

function piecesOf(node: DocNode): Piece[] {
  const pieces: Piece[] = [];
  let length = 0;
  const add = (piece: DistributiveOmit<Piece, "start">) => {
    pieces.push({ ...piece, start: length } as Piece);
    length += piece.text.length;
  };
  const inline = (parent: DocNode, plain: boolean) => {
    for (const [index, child] of parent.children.entries()) {
      if (!isNode(child)) {
        add({ kind: "text", text: child, parent, index, plain });
      } else if (child.tag === "br") add({ kind: "break", text: "\n", parent, node: child });
      else if (INLINE_TAGS.has(child.tag) && !WHOLE_SPANS.has(String(child.attrs["data-type"])))
        inline(child, plain && child.tag === "span");
      else add({ kind: "fixed", text: fixedText(child) });
    }
  };
  if (isTextBlock(node)) {
    inline(node, true);
    return pieces;
  }
  let previous: DocNode | null = null;
  for (const child of node.children) {
    if (!isNode(child)) {
      add({ kind: "fixed", text: child });
      continue;
    }
    const text = isTextBlock(child);
    if (previous) {
      const joined = text && isTextBlock(previous);
      add(
        joined
          ? { kind: "edge", text: "\n", into: previous, from: child }
          : { kind: "fixed", text: "\n" },
      );
    }
    if (text) inline(child, true);
    else add({ kind: "fixed", text: fixedText(child) });
    previous = child;
  }
  return pieces;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function fixedText(node: DocNode): string {
  const { attrs } = node;
  if (isUnreadable(node)) return "";
  const inner = node.children.map((child) => (isNode(child) ? fixedText(child) : child)).join("");
  if (inner) return inner;
  if (typeof attrs.name === "string" && attrs["data-type"] === "mention") return `@${attrs.name}`;
  if (isObject(attrs.metadata) && typeof attrs.metadata.formula === "string")
    return attrs.metadata.formula;
  for (const key of ["code", "text"]) if (typeof attrs[key] === "string") return attrs[key];
  return node.tag === "br" ? "\n" : "";
}

/** 只留下真正不同的部分，并避开不能改的片段；避不开时返回 null。 */
function narrow(pieces: readonly Piece[], change: TextChange): TextChange[] | null {
  const old = pieces.map(({ text }) => text).join("");
  const parts: TextChange[] = [];
  let { start } = change;
  let rest = change.text;
  for (const piece of pieces) {
    const end = piece.start + piece.text.length;
    if (piece.kind !== "fixed" || !piece.text || end <= change.start || piece.start >= change.end)
      continue;
    // 要换掉的范围里有提及：新的文字里也要原样有它，否则就是要改它。
    const at = piece.start >= start && end <= change.end ? rest.indexOf(piece.text) : -1;
    if (at === -1) return null;
    parts.push({ start, end: piece.start, text: rest.slice(0, at) });
    rest = rest.slice(at + piece.text.length);
    start = end;
  }
  parts.push({ start, end: change.end, text: rest });
  return parts
    .flatMap((part) => byLine(old, part))
    .map((part) => trimSame(old, part))
    .filter((part) => part.start < part.end || part.text);
}

/** 行数没变就一行一行地换，原来的分段和换行都留着。 */
function byLine(old: string, change: TextChange): TextChange[] {
  const lines = change.text.split("\n");
  const before = old.slice(change.start, change.end).split("\n");
  if (lines.length !== before.length) return [change];
  let { start } = change;
  return lines.map((text, index) => {
    const end = start + before[index]!.length;
    const part = { start, end, text };
    start = end + 1;
    return part;
  });
}

function trimSame(old: string, { start, end, text }: TextChange): TextChange {
  const before = old.slice(start, end);
  const most = Math.min(before.length, text.length);
  let head = 0;
  while (head < most && before[head] === text[head]) head++;
  if (isHalf(before, head) || isHalf(text, head)) head--;
  let tail = 0;
  while (tail < most - head && before.at(-1 - tail) === text.at(-1 - tail)) tail++;
  if (isHalf(before, before.length - tail) || isHalf(text, text.length - tail)) tail--;
  return { start: start + head, end: end - tail, text: text.slice(head, text.length - tail) };
}

/** 这个位置是不是切在一个表情符号中间。 */
function isHalf(text: string, position: number): boolean {
  return (
    position > 0 &&
    /[\uD800-\uDBFF]/u.test(text[position - 1] ?? "") &&
    /[\uDC00-\uDFFF]/u.test(text[position] ?? "")
  );
}

function replace(root: DocNode, { start, end, text }: TextChange): void {
  const covered = piecesOf(root).filter(
    (piece) => piece.start < end && piece.start + piece.text.length > start,
  );
  let pending = text.replaceAll("\n", LINE);
  const target = covered.find((piece) => piece.kind === "text");
  // 后面的先改：删掉前面的节点会让后面记着的下标作废。
  for (const piece of covered.toReversed()) {
    if (piece.kind === "text") {
      const from = Math.max(start - piece.start, 0);
      const inserted = piece === target ? pending : "";
      if (piece === target) pending = "";
      piece.parent.children[piece.index] =
        piece.text.slice(0, from) + inserted + piece.text.slice(end - piece.start);
    } else if (piece.kind === "break") {
      piece.parent.children.splice(piece.parent.children.indexOf(piece.node), 1);
    } else if (piece.kind === "edge") {
      piece.into.children.push(...piece.from.children);
      root.children.splice(root.children.indexOf(piece.from), 1);
    }
  }
  if (pending) insertAt(root, start, pending);
}

/** 插入的位置上没有要换掉的字：接在前一段文字后面，样式跟着它；链接和代码的末尾不算，免得变成链接。 */
function insertAt(root: DocNode, start: number, text: string): void {
  const near = piecesOf(root).filter((piece) => piece.kind === "text" && piece.plain);
  const before = near.findLast((piece) => piece.start + piece.text.length === start);
  const after = near.find((piece) => piece.start === start);
  const piece = before ?? after;
  if (piece?.kind === "text") {
    const now = piece.parent.children[piece.index] as string;
    piece.parent.children[piece.index] = before ? now + text : text + now;
    return;
  }
  const { block, index } = gapAt(root, start);
  block.children.splice(index, 0, textSpan(text));
}

/** start 落在哪个段落的第几个子节点前面。 */
function gapAt(root: DocNode, start: number): { block: DocNode; index: number } {
  const blocks = isTextBlock(root)
    ? [root]
    : root.children
        .filter((child) => isNode(child) && isTextBlock(child))
        .map((child) => child as DocNode);
  let position = 0;
  let last: DocNode | null = null;
  for (const block of blocks) {
    if (!isTextBlock(root)) position = offsetOf(root, block);
    last = block;
    for (const [index, child] of block.children.entries()) {
      if (position >= start) return { block, index };
      position += isNode(child)
        ? blockText({ tag: "p", attrs: {}, children: [child] }).length
        : child.length;
    }
    if (position >= start) return { block, index: block.children.length };
  }
  if (last) return { block: last, index: last.children.length };
  const block: DocNode = { tag: "p", attrs: {}, children: [] };
  root.children.push(block);
  return { block, index: 0 };
}

/** 单元格里这一段之前有多少个字。 */
function offsetOf(root: DocNode, block: DocNode): number {
  const index = root.children.indexOf(block);
  if (index === 0) return 0;
  const before = { ...root, children: root.children.slice(0, index) };
  return blockText(before).length + 1;
}

/** 把占位换成换行节点：换行只能放在段落下面一层，所以外面的样式要拆成两份。 */
function expandLines(root: DocNode): void {
  const blocks = isTextBlock(root) ? [root] : root.children.filter(isNode).filter(isTextBlock);
  for (const block of blocks) {
    block.children = block.children.flatMap((child) => {
      if (!hasLine(child)) return [child];
      return splitLines(child).flatMap((line, index) =>
        index === 0 ? [line] : [{ tag: "br", attrs: {}, children: [""] }, line],
      );
    });
  }
}

function hasLine(child: DocChild): boolean {
  return isNode(child) ? child.children.some(hasLine) : child.includes(LINE);
}

function splitLines(child: DocChild): DocChild[] {
  if (!isNode(child)) return child.split(LINE);
  const lines: DocChild[][] = [[]];
  for (const inner of child.children) {
    for (const [index, part] of splitLines(inner).entries()) {
      if (index > 0) lines.push([]);
      lines.at(-1)!.push(part);
    }
  }
  return lines.map((children) => ({ ...child, children }));
}
