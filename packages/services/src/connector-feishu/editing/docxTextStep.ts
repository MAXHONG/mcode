import { randomUUID } from "node:crypto";
import { ConnectorError, type EditSkipReason } from "@mcode/shared";
import type {
  EditChange,
  EditPlaceNow,
  EditStepPlace,
  PreparedChange,
  SkippedPlace,
} from "#src/connectors/editingData.js";
import { fieldsOf, type Fields } from "../payload.js";
import { namesIn, readDocx, type DocxText } from "./docxDocument.js";
import { contentMark, plainText, readPieces, rewrite, sameLook, toWrite } from "./docxElements.js";
import { blockOf, commentsOn } from "./docxPlans.js";
import {
  chunks,
  digestOf,
  prepared,
  skipPlace,
  stepOf,
  WHOLE_DOCUMENT,
  type EditOperation,
  type EditTarget,
} from "./operation.js";

type SetText = Extract<EditChange, { action: "set-text" }>;

/** 对一段文字的一处修改；find 为 null 是整段换掉。 */
interface TextEdit {
  item: number;
  find: string | null;
  text: string;
}

interface BlockRewrite {
  block: string;
  /** 发出前整块要和准备时一模一样，连样式和评论：平台只能整块替换。 */
  exact: string;
  /** 原来和写成之后的内容。 */
  mark: string;
  written: string;
  elements: Fields[];
  edits: TextEdit[];
}

interface TextRequest {
  blocks: BlockRewrite[];
  token: string;
}

/** 平台一次收 200 块；一处不是原样整步都不发，所以分得小一些。 */
const BLOCKS_PER_STEP = 20;

export async function prepareText(target: EditTarget, change: SetText): Promise<PreparedChange> {
  const { texts } = await readDocx(target);
  const skipped: SkippedPlace[] = [];
  const edits = new Map<string, TextEdit[]>();
  for (const [item, { blockId, seen, find, text }] of change.items.entries()) {
    const now = texts.get(blockId);
    const planned = edits.get(blockId) ?? [];
    const edit = { item, find, text };
    const reason = whyNot(now, seen, planned, edit);
    const place = { spot: now?.item.spot ?? WHOLE_DOCUMENT, columnId: null };
    if (reason) skipped.push(skipPlace(item, place, reason));
    else edits.set(blockId, [...planned, edit]);
  }
  const plans = [...edits].map(([blockId, wanted]) => planBlock(texts.get(blockId)!, wanted));
  return prepared(textSteps(plans), skipped);
}

/** 同一块里前面已经排好的几处先算上。 */
function whyNot(
  now: DocxText | undefined,
  seen: string,
  planned: readonly TextEdit[],
  { find, text }: TextEdit,
): EditSkipReason | null {
  if (!now) return "gone";
  if (!now.item.editable) return "read-only";
  if (find === null && now.item.text === text) return "unchanged";
  if (now.item.mark !== seen) return "changed-by-others";
  const current = applied(now.item.text, planned);
  const next = replaced(current, find, text);
  if (next === null) return "gone";
  return next === current ? "unchanged" : null;
}

/** 恰好出现一次才能换；换不了时为 null。 */
function replaced(current: string, find: string | null, text: string): string | null {
  if (find === null) return text;
  const at = find ? current.indexOf(find) : -1;
  if (at < 0 || current.indexOf(find, at + 1) >= 0) return null;
  return current.slice(0, at) + text + current.slice(at + find.length);
}

function applied(original: string, edits: readonly TextEdit[]): string {
  return edits.reduce((text, edit) => replaced(text, edit.find, edit.text) ?? text, original);
}

interface BlockPlan {
  rewrite: BlockRewrite;
  places: EditStepPlace[];
}

function planBlock(now: DocxText, edits: TextEdit[]): BlockPlan {
  const { item, pieces } = now;
  const after = applied(item.text, edits);
  const places = edits.map(
    (edit): EditStepPlace => ({
      item: edit.item,
      columnId: null,
      spot: item.spot,
      place: { kind: "block", blockId: item.blockId },
      before: item.text,
      after,
      restore: JSON.stringify(now.elements),
      undoable: true,
    }),
  );
  return { rewrite: rewriteOf(now, rewrite(pieces, after), edits), places };
}

function rewriteOf(now: DocxText, elements: Fields[], edits: TextEdit[]): BlockRewrite {
  const written = toWrite(elements, commentsOn(now));
  return {
    block: now.block.id,
    exact: digestOf(now.elements),
    mark: now.item.mark,
    written: contentMark(written),
    elements: written,
    edits,
  };
}

function textSteps(plans: readonly BlockPlan[]) {
  return chunks(plans, BLOCKS_PER_STEP).map((part) => {
    const request: TextRequest = { blocks: part.map((plan) => plan.rewrite), token: randomUUID() };
    return stepOf(
      "docx-text",
      request,
      part.flatMap(({ places }) => places),
    );
  });
}

export const docxTextStep: EditOperation<TextRequest> = {
  async ready(target, { blocks, token }) {
    const { texts, revision } = await readDocx(target);
    for (const { block, exact } of blocks) {
      const now = texts.get(block);
      if (!now || digestOf(now.elements) !== exact) throw new ConnectorError("conflict");
    }
    return {
      query: { document_revision_id: revision, client_token: token, user_id_type: "open_id" },
      body: {
        requests: blocks.map(({ block, elements }) => ({
          block_id: block,
          update_text_elements: { elements },
        })),
      },
    };
  },

  async check(target, { blocks }, step) {
    const { texts } = await readDocx(target);
    const states = new Map(
      blocks.map(({ block, mark, written }) => [block, stateOf(texts.get(block), mark, written)]),
    );
    return {
      places: step.places.map(({ place }) => states.get(blockOf(place))!),
      receipt: step.receipt,
    };
  },

  async undo(target, { blocks }, step) {
    const { texts } = await readDocx(target);
    const skipped: SkippedPlace[] = [];
    const plans: BlockPlan[] = [];
    const wanted = Map.groupBy(step.places.entries(), ([, { place }]) => blockOf(place));
    for (const { block, mark, written, elements: sent, edits } of blocks) {
      const places = wanted.get(block) ?? [];
      const [first] = places;
      if (!first) continue;
      const now = texts.get(block);
      const { restore } = first[1];
      const reason = reasonToKeep(now, mark, written);
      if (!now || reason || restore === null) {
        for (const [index, place] of places)
          skipped.push(skipPlace(index, place, reason ?? "not-undoable"));
        continue;
      }
      const undone = new Set(places.map(([, { item }]) => item));
      const original = (JSON.parse(restore) as unknown[]).map(fieldsOf);
      const pieces = readPieces(original, await namesIn(target, original));
      const left = edits.filter(({ item }) => !undone.has(item));
      const text = applied(plainText(pieces), left);
      // 写完之后没有人动过样式，就用原来的那几截，样式也一起回去。
      const elements = rewrite(sameLook(now.elements, sent) ? pieces : now.pieces, text);
      plans.push({
        rewrite: rewriteOf(now, elements, [{ item: 0, find: null, text }]),
        places: places.map(([index, { spot, place }]) => ({
          item: index,
          columnId: null,
          spot,
          place,
          before: now.item.text,
          after: text,
          restore: null,
          undoable: false,
        })),
      });
    }
    return prepared(textSteps(plans), skipped);
  },
};

function reasonToKeep(
  now: DocxText | undefined,
  mark: string,
  written: string,
): EditSkipReason | null {
  if (!now) return "gone";
  if (now.item.mark === written) return null;
  return now.item.mark === mark ? "unchanged" : "changed-by-others";
}

function stateOf(now: DocxText | undefined, mark: string, written: string): EditPlaceNow {
  if (!now) return { state: "gone" };
  const { text, mark: current } = now.item;
  if (current === written) return { state: "as-written", shown: text, place: null, mark: current };
  return current === mark ? { state: "as-before" } : { state: "different", shown: text };
}
