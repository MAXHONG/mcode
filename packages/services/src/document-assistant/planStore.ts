import type {
  AssistantCard,
  AssistantDanger,
  AssistantNotice,
  AssistantPlanItem,
  AssistantSkipReason,
  AssistantUnhandledComment,
  EditAction,
  EditColumnType,
  EditLoss,
  EditSpot,
} from "@mcode/shared";
import type { EditChange } from "#src/connectors/editingData.js";
import { insertComposition } from "./compositionStore.js";
import { type AssistantDb, statement } from "./database.js";
import { readJson, updateRow } from "./jsonColumns.js";

/** 卡片上的内容，不含编号、摘要，以及每次读取时现算的两种提示（缺授权、别的任务正在改）。 */
export type CardBody = AssistantCard extends infer Card
  ? Card extends unknown
    ? Omit<Card, "id" | "digest">
    : never
  : never;

export interface CardRow {
  id: string;
  task_id: string;
  kind: AssistantCard["kind"];
  digest: string;
  /** 原值清掉以后为空字符串。 */
  body: string;
  /** 计划卡片附带的 PlanAside，同意以后才写进任务；别的卡片为 null。 */
  aside: string | null;
  state: "open" | "decided" | "void";
  accepted: string | null;
  created_at: number;
}

/** 存进库里的待办；guide 是“怎么点”的编号，显示时再换成步骤。 */
export type StoredTodo = { text: string; guide: string | null } | { cannotSort: number };

/** 计划里要用户自己做的，和写明不处理的评论。 */
export interface PlanAside {
  todos: readonly StoredTodo[];
  unhandled: readonly AssistantUnhandledComment[];
}

/** 要做的事。同意之后才让模型逐处写内容的只有位置，seen 是出计划时读到的摘要。 */
export type ItemWork =
  | { kind: "change"; change: EditChange }
  | {
      kind: "write-rows";
      gridId: string;
      columns: Array<{ id: string; name: string }>;
      how: string;
      rows: Array<{ rowId: string; seen: string }>;
    }
  | { kind: "write-text"; how: string; blocks: Array<{ blockId: string; seen: string }> }
  /** 一条评论的改正文、回复、标成已解决分在三项里，执行时按评论合起来，前一样没写成就不做后面的。 */
  | {
      kind: "comments";
      part: "text" | "reply" | "resolve";
      each: Array<{
        commentId: string;
        mark: string;
        /** 按记录查评论的表里，是哪一行的。 */
        row: { gridId: string; rowId: string } | null;
        change: EditChange;
      }>;
    };

/** 这一项里的一处。reason 不为空的是出计划时就知道写不了的，结果里照样列出来。 */
export interface PlannedPlace {
  /** 在 work 里的下标。 */
  target: number;
  columnId: string | null;
  spot: EditSpot;
  before: string | null;
  after: string | null;
  reason?: AssistantSkipReason;
  expects?: EditColumnType;
}

export interface ItemRow {
  id: string;
  task_id: string;
  card_id: string | null;
  position: number;
  document: number;
  action: EditAction;
  /** AI 写的一句话。 */
  text: string;
  count: number;
  /** 做到这么多处为止，再多要重新问。 */
  max_places: number;
  /** 其中用户在网页上看不到的行。 */
  hidden: number;
  /** ItemEffect 的 JSON 数组。 */
  effects: string;
  grid_id: string | null;
  /** 哪一张表，给用户看的名字。 */
  grid: string | null;
  /** 可以写的列 id，JSON 数组；不分列的动作为空数组。 */
  columns: string;
  /** 给用户看的列名，JSON 数组，和 columns 一一对应。 */
  labels: string;
  added_at: AssistantPlanItem["addedAt"];
  /** 内容是同意以后才写的。 */
  written_later: number;
  danger: AssistantDanger | null;
  dangers: string;
  /** 原值清掉以后为 null。 */
  work: string | null;
  /** 拆成 changes 以后为 null。 */
  places: string | null;
  state: "proposed" | "approved" | "declined" | "void";
  approved_at: number | null;
}

/** 做之前要在卡片上说明的，和同名的 AssistantNotice 对应；loses- 开头的合成一条 undo-loses。 */
export type ItemEffect =
  | Extract<
      AssistantNotice["kind"],
      "affects-everyone" | "whole-undo" | "below-total" | "total-skips-rows"
    >
  | `loses-${EditLoss}`;

export interface NewItem {
  id: string;
  document: number;
  action: EditAction;
  text: string;
  /** 会写的处数，不含已经知道写不了的。 */
  count: number;
  hidden: number;
  effects: readonly ItemEffect[];
  gridId: string | null;
  grid: string | null;
  columns: readonly string[];
  labels: readonly string[];
  addedAt: AssistantPlanItem["addedAt"];
  isWrittenLater: boolean;
  danger: AssistantDanger | null;
  dangers: readonly AssistantDanger[];
  work: ItemWork;
  places: readonly PlannedPlace[];
  /** 现写内容的一项，AI 出计划时已经写好的几处。 */
  samples?: { targets: readonly number[]; change: EditChange };
}

/** 计划数的一半，至少 10 处：用户中途补充几处，不必重新问。要单独打勾的只认用户勾的那几处，不多给。 */
const placesAllowed = ({ count, dangers }: NewItem) =>
  dangers.length > 0 ? count : count + Math.max(Math.ceil(count / 2), 10);

export function insertCard(
  db: AssistantDb,
  taskId: string,
  card: { id: string; digest: string; body: CardBody; aside: PlanAside | null },
  now: number,
): void {
  statement(
    db,
    "INSERT INTO cards (id, task_id, kind, digest, body, aside, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    card.id,
    taskId,
    card.body.kind,
    card.digest,
    JSON.stringify(card.body),
    card.aside && JSON.stringify(card.aside),
    now,
  );
}

/** 等着用户的卡片，后出的在前。用户说话时，计划和补充询问留着，提问和授权摞在它们上面。 */
export function listOpenCards(db: AssistantDb, taskId: string): CardRow[] {
  return statement(
    db,
    "SELECT * FROM cards WHERE task_id = ? AND state = 'open' ORDER BY rowid DESC",
  ).all(taskId) as unknown as CardRow[];
}

/** 用户看到的只有最上面这一张，也只有它能点。 */
export function currentCard(db: AssistantDb, taskId: string): CardRow | null {
  return listOpenCards(db, taskId)[0] ?? null;
}

export function findCard(db: AssistantDb, taskId: string, cardId: string): CardRow | null {
  const row = statement(db, "SELECT * FROM cards WHERE id = ? AND task_id = ?").get(cardId, taskId);
  return (row as CardRow | undefined) ?? null;
}

export function lastCard(db: AssistantDb, taskId: string): CardRow | null {
  const row = statement(
    db,
    "SELECT * FROM cards WHERE task_id = ? ORDER BY rowid DESC LIMIT 1",
  ).get(taskId);
  return (row as CardRow | undefined) ?? null;
}

export function acceptedOf(card: CardRow): string[] {
  return readJson<string[]>(card.accepted, []);
}

export function cardBody(card: CardRow): CardBody | null {
  return readJson<CardBody | null>(card.body, null);
}

export function asideOf(card: CardRow): PlanAside {
  return readJson<PlanAside>(card.aside, { todos: [], unhandled: [] });
}

export function decideCard(db: AssistantDb, id: string, accepted: readonly string[]): void {
  updateRow<CardRow>(db, "cards", { id }, { state: "decided", accepted: JSON.stringify(accepted) });
}

/** 不再等的卡片。只作废一张时用 voidCard。 */
export function voidCards(db: AssistantDb, taskId: string): void {
  for (const { id } of listOpenCards(db, taskId)) voidCard(db, id);
}

export function voidCard(db: AssistantDb, id: string): void {
  updateRow<CardRow>(db, "cards", { id }, { state: "void" });
}

/** 以前同意的和还没有问的都不算数，已经写成的留在账本里。keptCard 是刚同意的那张卡片，它的几项留着。 */
export function voidItems(db: AssistantDb, taskId: string, keptCard: string | null = null): void {
  statement(
    db,
    `UPDATE items SET state = 'void'
    WHERE task_id = :taskId AND state IN ('proposed', 'approved')
      AND (:keptCard IS NULL OR card_id IS NOT :keptCard)`,
  ).run({ taskId, keptCard });
}

/** 新的计划出来了：还没有同意过的上一份收起来。 */
export function voidOpenPlan(db: AssistantDb, taskId: string): void {
  for (const { id, kind } of listOpenCards(db, taskId)) {
    if (kind !== "plan") continue;
    voidCard(db, id);
    for (const item of listItems(db, taskId, "proposed"))
      if (item.card_id === id) updateItem(db, item.id, { state: "void" });
  }
}

export function insertItems(
  db: AssistantDb,
  taskId: string,
  cardId: string | null,
  items: readonly NewItem[],
): void {
  const last = statement(
    db,
    "SELECT COALESCE(MAX(position), 0) AS position FROM items WHERE task_id = ?",
  ).get(taskId) as { position: number };
  for (const [index, item] of items.entries()) {
    statement(
      db,
      `INSERT INTO items (id, task_id, card_id, position, document, action, text, count, max_places,
        hidden, effects, grid_id, grid, columns, labels, added_at, written_later, danger, dangers,
        work, places, state)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed')`,
    ).run(
      item.id,
      taskId,
      cardId,
      last.position + index + 1,
      item.document,
      item.action,
      item.text,
      item.count,
      placesAllowed(item),
      item.hidden,
      JSON.stringify(item.effects),
      item.gridId,
      item.grid,
      JSON.stringify(item.columns),
      JSON.stringify(item.labels),
      item.addedAt,
      Number(item.isWrittenLater),
      item.danger,
      JSON.stringify(item.dangers),
      JSON.stringify(item.work),
      JSON.stringify(item.places),
    );
    if (item.samples)
      insertComposition(db, { taskId, item_id: item.id, ...item.samples }, Date.now());
  }
}

export function listItems(
  db: AssistantDb,
  taskId: string,
  state: ItemRow["state"] | null = null,
): ItemRow[] {
  return statement(
    db,
    `SELECT * FROM items WHERE task_id = :taskId AND (:state IS NULL OR state = :state)
    ORDER BY position`,
  ).all({ taskId, state }) as unknown as ItemRow[];
}

export function findItem(db: AssistantDb, id: string): ItemRow | null {
  const row = statement(db, "SELECT * FROM items WHERE id = ?").get(id);
  return (row as ItemRow | undefined) ?? null;
}

export function updateItem(
  db: AssistantDb,
  id: string,
  columns: Partial<Omit<ItemRow, "id" | "task_id">>,
): void {
  updateRow<ItemRow>(db, "items", { id }, columns);
}

export function workOf(item: ItemRow): ItemWork | null {
  return readJson<ItemWork | null>(item.work, null);
}

export function placesOf(item: ItemRow): PlannedPlace[] {
  return readJson<PlannedPlace[]>(item.places, []);
}

export function effectsOf(item: ItemRow): ItemEffect[] {
  return readJson<ItemEffect[]>(item.effects, []);
}

export function dangersOf(item: ItemRow): AssistantDanger[] {
  return readJson<AssistantDanger[]>(item.dangers, []);
}

export function columnsOf(item: ItemRow): string[] {
  return readJson<string[]>(item.columns, []);
}

export function labelsOf(item: ItemRow): string[] {
  return readJson<string[]>(item.labels, []);
}
