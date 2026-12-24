import { randomUUID } from "node:crypto";
import type {
  AssistantCommentPlan,
  AssistantDanger,
  AssistantNotice,
  AssistantPlanItem,
  EditLoss,
  LibraryModelRef,
} from "@mcode/shared";
import type { EditingAccount } from "#src/connectors/editing.js";
import type { ChangePlanner, PlanEntry } from "./changePlanner.js";
import { BATCH } from "./composer.js";
import { mainDanger } from "./dangers.js";
import type { AssistantDb } from "./database.js";
import type { DocumentBook, OpenDocument } from "./documentBook.js";
import { type DocumentRow, listDocuments } from "./documentStore.js";
import { type DraftItem, overwritten } from "./draftItems.js";
import { listChanges } from "./ledgerStore.js";
import {
  type CardBody,
  insertCard,
  insertItems,
  type ItemEffect,
  type ItemWork,
  type NewItem,
  type PlanAside,
  type PlannedPlace,
} from "./planStore.js";
import { isFirstUse } from "./settingsStore.js";
import { leftPlaces } from "./standingPlan.js";
import type { TaskRow } from "./taskStore.js";
import { digestOf } from "./threadStore.js";

const MIN_EXAMPLES = 3;
/** 一次平台写请求连同写之前的读、写之后的核对，和让模型写一批内容，各要大约多少秒。只用来告诉用户大约多久。 */
const REQUEST_SECONDS = 2.5;
const BATCH_SECONDS = 40;
/** 改到的段落超过全文一半、而且不少于这么多段，算改写大半篇。 */
const REWRITE_MIN = 10;

/** 给每一项编号。写不了的几处跟着同一次列的第一项，结果清单里才看得到。 */
export function toNewItems(
  entries: readonly PlanEntry[],
  rewritten: ReadonlySet<number>,
): NewItem[] {
  return entries.flatMap(({ drafts, skipped }) =>
    drafts.map((draft, index) => {
      const dangers: AssistantDanger[] = [
        ...draft.dangers,
        ...(draft.action === "set-text" && rewritten.has(draft.document.number)
          ? (["rewrite-most"] as const)
          : []),
      ];
      const { document, action, text, hidden, effects, gridId, grid, columns, labels } = draft;
      return {
        id: randomUUID(),
        document: document.number,
        action,
        text,
        count: draft.places.length,
        hidden,
        effects,
        gridId,
        grid,
        columns,
        labels,
        addedAt: draft.addedAt,
        isWrittenLater: "how" in draft.work,
        danger: mainDanger(dangers),
        dangers,
        work: draft.work,
        places: index === 0 ? [...draft.places, ...skipped] : draft.places,
        ...(draft.samples ? { samples: draft.samples } : {}),
      };
    }),
  );
}

/** 哪几篇会被改写大半：按整个任务累计，已经改过的也算。 */
export function rewrittenDocuments(
  db: AssistantDb,
  taskId: string,
  drafts: readonly DraftItem[],
  book: DocumentBook,
): Set<number> {
  const changed = new Map<number, Set<string>>();
  const add = (document: number, spot: unknown) => {
    const spots = changed.get(document) ?? new Set();
    changed.set(document, spots.add(JSON.stringify(spot)));
  };
  for (const { action, document, state, spot } of listChanges(db, taskId))
    if (action === "set-text" && state === "applied") add(document, JSON.parse(spot));
  for (const { action, document, places } of drafts)
    if (action === "set-text") for (const { spot } of places) add(document.number, spot);
  return new Set(
    [...changed].flatMap(([document, spots]) => {
      const blocks = book.texts.get(document)?.blocks ?? [];
      const total = blocks.filter(({ block }) => block.text.trim()).length;
      return spots.size >= REWRITE_MIN && spots.size > total / 2 ? [document] : [];
    }),
  );
}

type ShownPlace = Pick<PlannedPlace, "spot" | "columnId" | "before" | "after">;

/** 卡片上的一项；places 只含会写的几处，comments 是同一张卡片上逐条列出来的评论。 */
export function toCardItem(
  item: Pick<
    NewItem,
    "id" | "document" | "action" | "text" | "hidden" | "danger" | "grid" | "labels" | "addedAt"
  >,
  work: ItemWork,
  places: readonly ShownPlace[],
  comments: readonly AssistantCommentPlan[],
): AssistantPlanItem {
  const { id, document, action, text, hidden, danger, grid, labels, addedAt } = item;
  const how = "how" in work ? work.how : null;
  const listed = new Set(comments.map((comment) => comment.id));
  const inComments =
    danger === null &&
    work.kind === "comments" &&
    work.each.every(({ commentId }) => listed.has(commentId));
  const isListedInFull = danger !== null || action === "reply";
  const shown = isListedInFull ? places : how === null ? varied(places) : samplesFirst(places);
  return {
    id,
    document,
    action,
    text,
    grid,
    columns: [...labels],
    how,
    addedAt,
    inComments,
    count: places.length,
    exact: how === null,
    overwrites: overwritten(action, places),
    hidden,
    examples: inComments ? [] : shown.map(({ spot, before, after }) => ({ spot, before, after })),
    danger,
  };
}

/** 每一列、每一种公式至少一处：只看前几处，会看不出后面还写了别的。 */
function varied(places: readonly ShownPlace[]): ShownPlace[] {
  const seen = new Set<string>();
  const chosen = new Set(
    places.filter(({ columnId, after }) => {
      // 加行时一处是一整行，各格用“ | ”隔开。只有行号不同的公式算一种。
      const formulas = (after ?? "").split(" | ").filter((cell) => cell.startsWith("="));
      const kinds = [columnId ?? "", ...formulas.map((cell) => cell.replaceAll(/\d+/gu, "0"))];
      const added = kinds
        .map((kind) => `${columnId ?? ""} ${kind}`)
        .filter((key) => !seen.has(key));
      for (const key of added) seen.add(key);
      return added.length > 0;
    }),
  );
  for (const place of places) {
    if (chosen.size >= MIN_EXAMPLES) break;
    chosen.add(place);
  }
  return places.filter((place) => chosen.has(place));
}

/** 现写内容的，先列 AI 写好的样例，再举几处还没有写的。 */
function samplesFirst(places: readonly ShownPlace[]): ShownPlace[] {
  const [written, others] = [true, false].map((isWritten) =>
    places.filter(({ after }) => (after !== null) === isWritten),
  ) as [ShownPlace[], ShownPlace[]];
  return [...written, ...others.slice(0, Math.max(0, MIN_EXAMPLES - written.length))];
}

/** 做之前要让用户知道的：会通知别人、别人看到的也会变、不能逐处退回、合计算不上新的行、退回时回不来什么。 */
export function effectNotices(
  items: ReadonlyArray<Pick<NewItem, "document" | "action" | "count" | "effects">>,
): AssistantNotice[] {
  const replies = items
    .filter(({ action }) => action === "reply")
    .reduce((total, { count }) => total + count, 0);
  const effects = new Map<string, AssistantNotice>();
  const losses = new Map<number, Set<EditLoss>>();
  for (const { document, effects: own } of items)
    for (const effect of own) {
      const what = lossOf(effect);
      if (what) losses.set(document, (losses.get(document) ?? new Set()).add(what));
      else effects.set(`${effect} ${document}`, { kind: effect, document } as AssistantNotice);
    }
  return [
    ...(replies > 0 ? [{ kind: "notifies" as const, comments: replies }] : []),
    ...effects.values(),
    ...[...losses].map(([document, what]) => ({
      kind: "undo-loses" as const,
      document,
      what: [...what],
    })),
  ];
}

const lossOf = (effect: ItemEffect): EditLoss | null =>
  effect.startsWith("loses-") ? (effect.slice("loses-".length) as EditLoss) : null;

export function planNotices(
  db: AssistantDb,
  task: TaskRow,
  items: readonly NewItem[],
  documents: ReadonlyMap<number, OpenDocument>,
  { limited, cannotSort, entries }: Pick<ChangePlanner, "limited" | "cannotSort" | "entries">,
  known: readonly EditingAccount[],
): AssistantNotice[] {
  const rows = listDocuments(db, task.id);
  const numbers = new Set(items.map(({ document }) => document));
  const targets = rows.filter(({ number }) => numbers.has(number));
  const model: LibraryModelRef = { providerId: task.provider_id, modelId: task.model_id };
  const accounts = new Map(
    targets.map((row) => [
      row.account_id!,
      { connector: row.connector!, accountId: row.account_id! },
    ]),
  );
  const left = leftPlaces(db, task.id);
  const minutes = minutesFor(entries.flatMap(({ drafts }) => drafts));
  const isUnverified = (accountId: string) =>
    known.some((account) => account.accountId === accountId && !account.identified);
  return [
    ...[...accounts.keys()].map((accountId) => ({
      kind: "identity" as const,
      accountId,
      ...(isUnverified(accountId) ? { unverified: true as const } : {}),
    })),
    { kind: "model", model },
    ...effectNotices(items),
    ...[...cannotSort].map((document) => ({ kind: "cannot-sort" as const, document })),
    ...targets.map((row) => undoNotice(row, documents.get(row.number))),
    ...rows
      .filter((row) => row.complete === 0)
      .map(({ number }) => ({ kind: "incomplete" as const, document: number })),
    ...(left > 0 ? [{ kind: "replaces-plan" as const, places: left }] : []),
    ...(limited
      ? [
          {
            kind: "limited" as const,
            places: items.reduce((total, { count }) => total + count, 0),
          },
        ]
      : []),
    ...(minutes > 0 ? [{ kind: "takes-minutes" as const, minutes }] : []),
    ...([...accounts.values()].some((account) => isFirstUse(db, account, model.providerId))
      ? [{ kind: "first-time" as const }]
      : []),
  ];
}

/** 不到一分钟的为 0。 */
function minutesFor(drafts: readonly DraftItem[]): number {
  const seconds = drafts.reduce((total, { work, requests }) => {
    const units = "how" in work ? ("rows" in work ? work.rows : work.blocks).length : 0;
    return total + requests * REQUEST_SECONDS + Math.ceil(units / BATCH) * BATCH_SECONDS;
  }, 0);
  return seconds < 60 ? 0 : Math.ceil(seconds / 60);
}

/** 能存、能用接口退回的写“整篇退回”；没存成的只能逐处退回。 */
function undoNotice(row: DocumentRow, document: OpenDocument | undefined): AssistantNotice {
  const version = document?.online?.abilities.version;
  const failed = row.version_state !== null && row.version_state !== "saved";
  return version?.restorable && !failed
    ? { kind: "undo", document: row.number, way: "version", keptDays: version.keptDays }
    : { kind: "undo", document: row.number, way: "values", keptDays: null };
}

export function planBody(
  input: {
    note: string;
    items: readonly NewItem[];
    comments: AssistantCommentPlan[];
    notices: AssistantNotice[];
  },
  documents: ReadonlyMap<number, OpenDocument>,
  book: DocumentBook,
): CardBody {
  const numbers = new Set(input.items.map(({ document }) => document));
  const changed = new Set([...numbers].map((number) => documents.get(number)?.libraryId));
  const read = [...documents.values()].filter(
    ({ number }) =>
      !numbers.has(number) &&
      (book.texts.has(number) ||
        [...book.grids.keys()].some((key) => key.startsWith(`${number} `))),
  );
  return {
    kind: "plan",
    note: input.note,
    items: input.items.map((item) =>
      toCardItem(
        item,
        item.work,
        item.places.filter(({ reason }) => !reason),
        input.comments,
      ),
    ),
    comments: input.comments,
    // 要改的那一篇在资料库里搜到过，也不算另外的资料。
    sources: [
      ...new Set([
        ...read.map(({ title }) => title),
        ...[...book.sources].flatMap(([id, title]) => (changed.has(id) ? [] : [title])),
      ]),
    ],
    notices: input.notices,
  };
}

export function postCard(
  db: AssistantDb,
  taskId: string,
  body: CardBody,
  items: readonly NewItem[],
  now: number,
  aside: PlanAside | null = null,
): string {
  const id = randomUUID();
  // 带上编号：两张内容一样的卡片，摘要也不同，同意前一张的点击不会落到后一张上。
  insertCard(db, taskId, { id, digest: digestOf([id, body]), body, aside }, now);
  insertItems(db, taskId, id, items);
  return id;
}
