import {
  type AssistantDanger,
  ASSISTANT_LIMITS,
  type AssistantPlanItem,
  type EditAction,
  type EditSpot,
} from "@mcode/shared";
import type { EditChange, PreparedChange } from "#src/connectors/editingData.js";
import { narrowChange, placeKey, type PlaceKey, withNewOptions } from "./changeShape.js";
import { dangersOfPlace, type DangerSource, mainDanger } from "./dangers.js";
import type { OpenDocument } from "./documentBook.js";
import { type GridSnapshot, type LabeledRow, totalRow } from "./gridSnapshot.js";
import type { ItemEffect, ItemWork, NewItem, PlannedPlace } from "./planStore.js";
import { ToolInputError } from "./toolInput.js";

/** 计划里的一项，还没有交给用户。同一次工具调用里要单独打勾的分成另外几项。 */
export interface DraftItem {
  document: OpenDocument;
  action: EditAction;
  /** 模型写的一句话。 */
  text: string;
  gridId: string | null;
  /** 哪一张表和会写哪几列，给用户看的名字；labels 和 columns 一一对应。 */
  grid: string | null;
  columns: string[];
  labels: string[];
  addedAt: AssistantPlanItem["addedAt"];
  work: ItemWork;
  places: PlannedPlace[];
  /** 现写内容的，AI 先写好的几处。 */
  samples?: NewItem["samples"];
  dangers: AssistantDanger[];
  /** 其中用户在网页上看不到的行。 */
  hidden: number;
  effects: ItemEffect[];
  /** 要发几次平台请求，用来估要多久。 */
  requests: number;
}

export interface DraftResult {
  drafts: DraftItem[];
  /** 已经是要写的内容，不用写。 */
  unchanged: number;
  /** 写不了的，结果里照样列出来。 */
  skipped: PlannedPlace[];
}

/** 出计划时就知道写不了的，不在 work 里。 */
const NOT_IN_WORK = -1;

type Prepare = (change: EditChange) => Promise<PreparedChange>;
/** steps 是写这一处的那几步。 */
type Found = PlannedPlace & { undoable: boolean; steps: number[] };

/** 让连接器数清楚有几处、原来是什么、哪些写不了，再把危险的分出来。prepare 不写任何东西。 */
export async function draftChange(
  input: {
    document: OpenDocument;
    change: EditChange;
    text: string;
    snapshot: GridSnapshot | null;
  },
  source: DangerSource,
  prepare: Prepare,
): Promise<DraftResult> {
  const { change, snapshot } = input;
  const first = await prepare(change);
  const groups = new Map<AssistantDanger | null, { change: EditChange; places: Found[] }>();
  const dangers = new Map<AssistantDanger | null, Set<AssistantDanger>>();
  const sort = (from: EditChange, places: readonly Found[], extra: readonly AssistantDanger[]) => {
    for (const place of places) {
      const found = [...dangersOfPlace(from, place, place, source), ...extra];
      const main = mainDanger(found);
      const group = groups.get(main) ?? { change: from, places: [] };
      group.places.push(place);
      groups.set(main, group);
      const known = dangers.get(main) ?? new Set();
      for (const danger of found) known.add(danger);
      dangers.set(main, known);
    }
  };
  sort(change, placesIn(first), []);

  const missing = first.skipped.filter(({ reason }) => reason === "option-missing");
  let skippedPlaces = first.skipped.filter(({ reason }) => reason !== "option-missing");
  if (missing.length > 0) {
    const keys = missing.map(({ item, columnId }) => ({ target: item, columnId }));
    const options = (columnId: string) =>
      snapshot?.columns.find(({ id }) => id === columnId)?.options ?? [];
    const widened = withNewOptions(change, keys, options);
    const { change: only, targets } = narrowChange(widened, keys);
    const second = await prepare(only);
    const back = <T extends PlaceKey>(place: T): T => ({
      ...place,
      target: targets[place.target]!,
    });
    sort(widened, placesIn(second).map(back), ["new-option"]);
    skippedPlaces = [
      ...skippedPlaces,
      ...second.skipped.map((place) => ({ ...place, item: targets[place.item]! })),
    ];
  }

  const drafts = [...groups].map(([main, group]) => {
    const isLocked = group.places.some(({ undoable }) => !undoable);
    return toDraft(
      input,
      group.change,
      group.places,
      [...dangers.get(main)!],
      [
        ...(first.affectsEveryone ? (["affects-everyone"] as const) : []),
        ...(isLocked && source.restorable ? (["whole-undo"] as const) : []),
        ...(addedAt(input) === "below-total" ? (["below-total"] as const) : []),
        ...(first.totalSkipsRows ? (["total-skips-rows"] as const) : []),
        ...(first.undoLoses ?? []).map((what) => `loses-${what}` as const),
      ],
    );
  });
  return {
    drafts,
    unchanged: skippedPlaces.filter(({ reason }) => reason === "unchanged").length,
    skipped: skippedPlaces
      .filter(({ reason }) => reason !== "unchanged")
      .map(({ columnId, spot, reason, expects }) => ({
        target: NOT_IN_WORK,
        columnId,
        spot,
        before: null,
        after: null,
        reason,
        ...(expects ? { expects } : {}),
      })),
  };
}

/** 在线表格接在最后有内容的一行下面，也就是合计下面；一行一条记录的表没有合计行。 */
function addedAt({
  document,
  change,
  snapshot,
}: Parameters<typeof draftChange>[0]): DraftItem["addedAt"] {
  if (change.action !== "add-rows") return null;
  if (change.above) return "above-total";
  return document.kind === "sheet" && snapshot && totalRow(snapshot) ? "below-total" : "end";
}

/** 一处要几步才做得完的只算一处。 */
function placesIn(prepared: PreparedChange): Found[] {
  const places = new Map<string, Found>();
  for (const [index, step] of prepared.steps.entries())
    for (const place of step.places) {
      const key = placeKey(place.item, place.columnId);
      const known = places.get(key);
      if (known) {
        known.undoable &&= place.undoable;
        known.steps.push(index);
      } else
        places.set(key, {
          target: place.item,
          columnId: place.columnId,
          spot: place.spot,
          before: place.before,
          after: place.after,
          undoable: place.undoable,
          steps: [index],
        });
    }
  return [...places.values()];
}

function toDraft(
  input: Parameters<typeof draftChange>[0],
  change: EditChange,
  places: readonly Found[],
  dangers: AssistantDanger[],
  effects: ItemEffect[],
): DraftItem {
  const { document, text, snapshot } = input;
  const narrowed = narrowChange(change, places);
  const columns = columnsIn(narrowed.change);
  const targets = new Map(narrowed.targets.map((target, index) => [target, index]));
  const hiddenRows = new Set(
    snapshot?.rows.flatMap(({ row }) => (row.hidden ? [row.rowId] : [])) ?? [],
  );
  return {
    document,
    action: change.action,
    text,
    gridId: "gridId" in change ? change.gridId : (snapshot?.grid.id ?? null),
    grid: snapshot?.grid.name ?? null,
    columns,
    labels: columns.map((column) => snapshot?.columns.find(({ id }) => id === column)?.label ?? ""),
    addedAt: addedAt(input),
    work: { kind: "change", change: narrowed.change },
    places: places.map(({ undoable: _undoable, steps: _steps, ...place }) => ({
      ...place,
      target: "items" in change ? targets.get(place.target)! : 0,
    })),
    dangers,
    hidden: places.filter(({ target }) => hiddenRows.has(rowIdOf(change, target) ?? "")).length,
    effects,
    requests: new Set(places.flatMap(({ steps }) => steps)).size,
  };
}

function columnsIn(change: EditChange): string[] {
  if (change.action !== "set-values" && change.action !== "add-rows") return [];
  return [...new Set(change.items.flatMap(({ values }) => Object.keys(values)))];
}

function rowIdOf(change: EditChange, target: number): string | null {
  if (change.action === "set-values") return change.items[target]?.rowId ?? null;
  if (change.action !== "remove") return null;
  const place = change.items[target]?.place;
  return place?.kind === "row" ? place.rowId : null;
}

/** 没有列名、行号时为 null。 */
export function cellSpot(snapshot: GridSnapshot, { row }: LabeledRow, columnId: string): EditSpot {
  return {
    kind: "cell",
    grid: snapshot.grid.name,
    row: row.row,
    name: row.name,
    column: snapshot.columns.find(({ id }) => id === columnId)?.name || null,
  };
}

/** 这份文档能不能做这个动作；不能的写明原因，让模型换个办法或告诉用户。 */
export function requireAction(document: OpenDocument, action: EditAction): void {
  const { online, number } = document;
  if (!online) throw new ToolInputError(`文档 ${number} 是资料库里的资料，只能读，不能改。`);
  if (online.restricted)
    throw new ToolInputError(`文档 ${number} 的所有者禁止复制和下载，不能改。`);
  const isComment = action === "reply" || action === "resolve";
  if (online.canEdit === "no" && !isComment)
    throw new ToolInputError(
      `用户在文档 ${number} 里只能查看，不能改。告诉用户先向文档所有者申请编辑权限，再说一次。`,
    );
  if (isComment && online.canComment === "no")
    throw new ToolInputError(`用户在文档 ${number} 里不能评论，所以不能回复，也不能标成已解决。`);
  if (!online.abilities.actions.includes(action))
    throw new ToolInputError(
      `接口不能对文档 ${number} ${ACTION_NAMES[action]}。照实告诉用户这一样做不了；“怎么点”里有对应的步骤就一起给。`,
    );
}

export const ACTION_NAMES: Readonly<Record<EditAction, string>> = {
  "set-text": "改段落",
  "insert-text": "插入段落",
  "set-values": "填写格子",
  "add-rows": "加行",
  remove: "删除",
  sort: "排序",
  "add-view": "新建筛选视图",
  reply: "回复评论",
  resolve: "把评论标成已解决",
};

/** 其中原来有内容、会被换掉的有几处。 */
export function overwritten(
  action: EditAction,
  places: ReadonlyArray<Pick<PlannedPlace, "before">>,
): number {
  if (action !== "set-text" && action !== "set-values") return 0;
  return places.filter(({ before }) => before?.trim()).length;
}

/** 一次最多改这么多处，超过的先做前面的。 */
export const roomFor = (used: number) => Math.max(0, ASSISTANT_LIMITS.places - used);
