import { useMemo } from "react";
import type {
  AssistantDocument,
  AssistantPlanItem,
  AssistantRows,
  AssistantSkipReason,
  AssistantTask,
  EditAction,
  EditColumnType,
  EditSpot,
} from "@mcode/shared";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";

const DAY_MS = 86_400_000;

type Values = Record<string, string | number>;

export interface WorkbenchText {
  /** `documentAssistant.*` 的文案。 */
  text(id: string, values?: Values): string;
  /** 带数量的文案，数量是 {count}。英文的单数另写一条 `.one`，中文两条一样。 */
  counted(id: string, value: number, values?: Values): string;
  count(value: number): string;
  /** 当天写时分，其他日期带月日。 */
  moment(timestamp: number): string;
  day(timestamp: number): string;
  /** 从现在起还有几天，至少写 1 天。 */
  daysLeft(timestamp: number): number;
  /** “2026-11”写成“2026年11月”。 */
  month(value: string): string;
  /** 加上书名号。 */
  title(title: string): string;
  list(items: readonly string[]): string;
  documentTitle(documents: readonly AssistantDocument[], number: number): string;
  /** 改到了的几篇；一处都没有改成时，是原本打算改的几篇。 */
  changedDocuments(task: Pick<AssistantTask, "documents" | "plan">): AssistantDocument[];
  /** 位置。同一批里不止一张表时带上表名。 */
  spot(spot: EditSpot, withGrid?: boolean): string;
  /** 计划里的一项要做什么、多少处，例如“删除 12 行”。 */
  action(item: ActionItem, count: number, exact?: boolean): string;
  /** 这一项已经做了多少，例如“删掉了 12 行”。 */
  did(item: ActionItem, count: number): string;
  reason(reason: AssistantSkipReason, expects?: EditColumnType | null): string;
  /** 没做的原因。排序说的是整张表，说法和别的不一样。 */
  whyMissed(action: EditAction, reason: AssistantSkipReason | null): string;
  condition(condition: AssistantRows["conditions"][number]): string;
}

type ActionItem = Pick<AssistantPlanItem, "action" | "danger" | "grid">;

/** 清空格子、删行和删段落是不同的事，分开说。 */
function actionId({ action, danger, grid }: ActionItem): string {
  if (action === "remove") return grid === null ? "remove-paragraphs" : "remove-rows";
  return action === "set-values" && danger === "remove" ? "clear" : action;
}

/** 排序时，这几种原因说的是整张表，不是某一格。 */
const UNSORTABLE: ReadonlySet<AssistantSkipReason> = new Set([
  "read-only",
  "merged-cell",
  "formula",
]);

const DATE = /^\d{4}-\d{1,2}(?:-\d{1,2})?/u;

/** 界面上的文字都在这里按语言拼；来自文档和 AI 的字原样放进去，不解释其中的格式。 */
export function useWorkbenchText(): WorkbenchText {
  const { intl, locale } = useMcodeIntl();
  return useMemo(() => {
    const number = new Intl.NumberFormat(locale);
    const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
    const date = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" });
    const dateTime = new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    const yearMonth = new Intl.DateTimeFormat(locale, { year: "numeric", month: "long" });

    const text: WorkbenchText["text"] = (id, values) =>
      intl.formatMessage({ id: `documentAssistant.${id}` }, values);
    const count = (value: number) => number.format(value);
    const counted: WorkbenchText["counted"] = (id, value, values) =>
      text(value === 1 ? `${id}.one` : id, { count: count(value), ...values });
    const list = (items: readonly string[]) =>
      items.join(intl.formatMessage({ id: "common.listSeparator" }));
    const title = (value: string) => text("titleMark", { title: value });
    const parts = (values: ReadonlyArray<string | null>) =>
      values.filter((value) => value !== null && value !== "").join(" · ");
    const rowText = (row: number | null, name: string) => {
      const label = row === null ? null : text("spot.row", { row: count(row) });
      if (label && name) return text("spot.named", { spot: label, name });
      return label ?? (name || text("spot.record"));
    };

    const spot: WorkbenchText["spot"] = (place, withGrid = false) => {
      switch (place.kind) {
        case "paragraph":
          return parts([
            place.heading,
            place.index === 0
              ? text("spot.heading")
              : text("spot.paragraph", { index: count(place.index) }),
          ]);
        case "table-cell":
          return parts([
            place.heading,
            text("spot.table", { table: count(place.table) }),
            text("spot.row", { row: count(place.row) }),
            place.column,
          ]);
        case "row":
          return parts([withGrid ? place.grid : null, rowText(place.row, place.name)]);
        case "cell":
          return parts([
            withGrid ? place.grid : null,
            rowText(place.row, place.name),
            place.column,
          ]);
        case "comment":
          return place.quote
            ? text("spot.comment", { quote: place.quote })
            : text("spot.wholeComment");
        case "grid":
          return text("spot.grid", { grid: place.grid });
        case "document":
          return text("spot.document");
      }
    };

    const reasonText: WorkbenchText["reason"] = (reason, expects) =>
      reason === "invalid-value" && expects
        ? text("reason.expects", { type: text(`column.${expects}`) })
        : text(`reason.${reason}`);

    return {
      text,
      counted,
      count,
      moment: (timestamp) =>
        new Date(timestamp).toDateString() === new Date().toDateString()
          ? clock.format(timestamp)
          : dateTime.format(timestamp),
      day: (timestamp) => date.format(timestamp),
      daysLeft: (timestamp) => Math.max(1, Math.ceil((timestamp - Date.now()) / DAY_MS)),
      month: (value) => yearMonth.format(new Date(`${value}-01T00:00:00`)),
      title,
      list,
      documentTitle: (documents, documentNumber) =>
        title(documents.find((item) => item.number === documentNumber)?.title ?? ""),
      changedDocuments: ({ documents, plan }) => {
        const items = plan?.items ?? [];
        const changed = items.filter(({ applied, undone, unknown }) => applied + undone + unknown);
        const numbers = new Set(
          (changed.length > 0 ? changed : items).map((item) => item.document),
        );
        return numbers.size > 0
          ? documents.filter(({ number: own }) => numbers.has(own))
          : documents.filter(({ role }) => role === "target");
      },
      spot,
      action: (item, places, exact = true) =>
        item.action === "sort"
          ? text("action.sort")
          : exact
            ? counted(`action.${actionId(item)}`, places)
            : text("about", { action: counted(`action.${actionId(item)}`, places) }),
      did: (item, places) =>
        item.action === "sort" ? text("did.sort") : counted(`did.${actionId(item)}`, places),
      reason: reasonText,
      whyMissed: (action, reason) => {
        if (reason === null) return text("reason.user-said");
        if (action !== "sort") return reasonText(reason);
        if (UNSORTABLE.has(reason)) return text("reason.unsortable");
        return reason === "not-undoable" ? text("reason.sortNotUndoable") : reasonText(reason);
      },
      condition: ({ column, test, values }) => {
        const isDate = DATE.test(values[0] ?? "") && (test === "at-least" || test === "at-most");
        return text(`test.${test}${isDate ? ".date" : ""}`, { column, value: list(values) }).trim();
      },
    };
  }, [intl, locale]);
}

/** 同一批位置里不止一张表，才需要写表名。 */
export function hasSeveralGrids(spots: readonly EditSpot[]): boolean {
  return new Set(spots.flatMap((spot) => ("grid" in spot ? [spot.grid] : []))).size > 1;
}
