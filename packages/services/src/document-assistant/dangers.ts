import type { AssistantDanger } from "@mcode/shared";
import type { EditChange } from "#src/connectors/editingData.js";
import { isRemoval, type PlaceKey, textsAfter } from "./changeShape.js";
import type { OpenDocument } from "./documentBook.js";
import { hasNewLink, type KnownText } from "./links.js";
import type { TaskMemory } from "./taskMemory.js";

/** 有几种时，卡片上只写最前面的一种。 */
const ORDER: readonly AssistantDanger[] = [
  "remove",
  "irreversible",
  "rewrite-most",
  "new-link",
  "new-option",
];

export function mainDanger(dangers: readonly AssistantDanger[]): AssistantDanger | null {
  return ORDER.find((danger) => dangers.includes(danger)) ?? null;
}

export interface DangerSource {
  /** 这一篇能不能用接口整篇退回。 */
  restorable: boolean;
  /** 不用看有没有新网址时为 null。 */
  known: KnownText | null;
}

/** 这一处要不要单独打勾。改写大半篇要看整个任务，不在这里。 */
export function dangersOfPlace(
  change: EditChange,
  key: PlaceKey,
  place: { before: string | null; undoable: boolean },
  { restorable, known }: DangerSource,
): AssistantDanger[] {
  const dangers: AssistantDanger[] = [];
  if (isRemoval(change, key, place.before)) dangers.push("remove");
  if (!place.undoable && !restorable) dangers.push("irreversible");
  if (
    known !== null &&
    textsAfter(change, key, place.before).some((text) => hasNewLink(text, known))
  )
    dangers.push("new-link");
  return dangers;
}

/** 这一篇读到过的全部文字，和用户说过的话。 */
export function knownText({ book }: TaskMemory, document: OpenDocument, words: string): KnownText {
  const blocks = book.texts.get(document.number)?.blocks.map(({ block }) => block.text) ?? [];
  const cells = [...book.grids]
    .filter(([key]) => key.startsWith(`${document.number} `))
    .flatMap(([, { rows }]) =>
      rows.flatMap(({ row }) => Object.values(row.cells).map(({ shown }) => shown)),
    );
  return { words, document: [...blocks, ...cells].join("\n") };
}
