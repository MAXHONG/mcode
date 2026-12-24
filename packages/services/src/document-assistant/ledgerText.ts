import type { AssistantSkipReason, AssistantStepState, EditSpot } from "@mcode/shared";
import type { AssistantDb } from "./database.js";
import { listDocuments } from "./documentStore.js";
import { ACTION_NAMES } from "./draftItems.js";
import { type ChangeRow, listChanges } from "./ledgerStore.js";
import { type ItemRow, listItems, listOpenCards } from "./planStore.js";
import { clipText, listText, oneLine } from "./resultText.js";
import { skipReasonText } from "./skipReasons.js";
import { extraItems } from "./standingPlan.js";

const MAX_LISTED = 40;
const MAX_SPOT_CHARS = 600;

/** 位置写成一句话给模型看；界面自己按语言拼。 */
export function spotText(spot: EditSpot): string {
  switch (spot.kind) {
    case "paragraph": {
      const place = spot.index === 0 ? "标题" : `第 ${spot.index} 段`;
      return spot.heading ? `“${clipText(oneLine(spot.heading), 30)}”${place}` : place;
    }
    case "table-cell":
      return `表格 ${spot.table} 第 ${spot.row} 行 ${spot.column ?? ""}`.trim();
    case "row":
    case "cell": {
      const row = spot.row === null ? `“${clipText(oneLine(spot.name), 30)}”` : `第 ${spot.row} 行`;
      return spot.kind === "cell" && spot.column ? `${row}“${oneLine(spot.column)}”` : row;
    }
    case "comment":
      return spot.quote ? `评论（划中“${clipText(oneLine(spot.quote), 30)}”）` : "全文评论";
    case "grid":
      return `表“${oneLine(spot.grid)}”`;
    case "document":
      return "整份文档";
  }
}

const STATE_TEXTS: Partial<Record<AssistantStepState, string>> = {
  "not-applied": "没有写成",
  unknown: "不确定有没有写进去，等用户确认，不要再碰",
  skipped: "没有写",
  undone: "已经退回",
};

const isLeft = ({ state }: ChangeRow) => state === "ready" || state === "sending";

const titlesOf = (db: AssistantDb, taskId: string): Map<number, string> =>
  new Map(listDocuments(db, taskId).map(({ number, title }) => [number, oneLine(title)]));

/** 原来的计划里还没有做的，由程序写给模型：用户只是问一句时，它得知道这些还在。没有时为空。 */
export function standingText(db: AssistantDb, taskId: string): string {
  const titles = titlesOf(db, taskId);
  const lineOfItem = ({ document, action, text }: ItemRow, count: number) =>
    `- 《${titles.get(document) ?? ""}》${ACTION_NAMES[action]} ${count} 处：${clipText(oneLine(text), 200)}`;
  const plans = new Set(
    listOpenCards(db, taskId).flatMap(({ id, kind }) => (kind === "plan" ? [id] : [])),
  );
  const left = Map.groupBy(listChanges(db, taskId).filter(isLeft), ({ item_id: id }) => id);
  const parts: Array<[string, string[]]> = [
    [
      "已经交给用户，还没有点“开始”的：",
      listItems(db, taskId, "proposed").flatMap((item) =>
        item.card_id !== null && plans.has(item.card_id) ? [lineOfItem(item, item.count)] : [],
      ),
    ],
    [
      "用户同意过，还没有做的：",
      listItems(db, taskId, "approved").flatMap((item) => {
        const count = left.get(item.id)?.length ?? 0;
        return count > 0 ? [lineOfItem(item, count)] : [];
      }),
    ],
    [
      "做的时候发现要再问用户，还没有决定的：",
      extraItems(db, taskId).map((item) => lineOfItem(item, item.count)),
    ],
  ];
  return parts.flatMap(([title, lines]) => (lines.length > 0 ? [title, ...lines] : [])).join("\n");
}

/** 账本里的进度，由程序写给模型：不靠模型记做到哪里了。没有动过时为空。 */
export function ledgerText(db: AssistantDb, taskId: string): string {
  const changes = listChanges(db, taskId).filter((change) => !isLeft(change));
  if (changes.length === 0) return "";
  const titles = titlesOf(db, taskId);
  const applied = [
    ...Map.groupBy(
      changes.filter(({ state }) => state === "applied"),
      ({ document, action }) => `《${titles.get(document) ?? ""}》${ACTION_NAMES[action]}`,
    ),
  ].map(([what, rows]) => {
    const spots = rows.map(({ spot }) => spotText(JSON.parse(spot) as EditSpot));
    return `${what} ${rows.length} 处（当时在${listText([...new Set(spots)], "、", MAX_SPOT_CHARS)}）`;
  });
  const others = changes.filter(({ state }) => state !== "applied");
  return [
    ...(applied.length > 0 ? [`已经改好：${applied.join("；")}。`] : []),
    ...(others.length > 0
      ? ["没有改成的：", ...others.slice(0, MAX_LISTED).map((change) => lineOf(change, titles))]
      : []),
    ...(others.length > MAX_LISTED ? [`……一共 ${others.length} 处`] : []),
  ].join("\n");
}

function lineOf(change: ChangeRow, titles: ReadonlyMap<number, string>): string {
  const reason = change.reason ? `：${skipReasonText(change.reason as AssistantSkipReason)}` : "";
  return `- 《${titles.get(change.document) ?? ""}》${spotText(JSON.parse(change.spot) as EditSpot)}，${STATE_TEXTS[change.state] ?? ""}${reason}`;
}
