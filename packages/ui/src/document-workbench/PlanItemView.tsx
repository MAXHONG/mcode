import { useState } from "react";
import type { AssistantPlanItem } from "@mcode/shared";
import { TID_ASSISTANT_CHOICE, TID_ASSISTANT_PLAN_ALL, testId } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { cn } from "@/components/lib/utils.js";
import { ChangeValues } from "./ChangeValues.js";
import { PlanItemDialog } from "./PlanItemDialog.js";
import { hasSeveralGrids, useWorkbenchText, type WorkbenchText } from "./workbenchText.js";

type Example = AssistantPlanItem["examples"][number];

/** 卡片里先看几处，全部的点开看。要做好几件事时每件少看一点，不然后面的事被挤到下面去。 */
const EXAMPLES = { alone: 3, among: 2 };
/** 改好几列时每列都看一处，再多就点开看。 */
const MAX_COLUMNS = 5;

/** 打勾是不是同意，只看这里；onTick 为 null 时没有勾选框，点“开始”就一起做。 */
export function PlanItemView({
  item,
  documentTitle,
  alone,
  ticked,
  onTick,
}: {
  item: AssistantPlanItem;
  /** 整张卡片只有这一项。 */
  alone: boolean;
  /** 一张卡片里不止一篇时，写明是哪一篇。 */
  documentTitle: string | null;
  ticked: boolean;
  onTick: ((on: boolean) => void) | null;
}) {
  const workbench = useWorkbenchText();
  const { text, count, counted, action, spot } = workbench;
  const [listing, setListing] = useState(false);
  // 开始以后才写的，没写好的几处没有内容可看，一行行列“开始以后再写”没有用；排序没有哪一处可举例。
  const written = item.examples.filter(
    ({ before, after }) => after !== null || (item.how === null && before !== null),
  );
  const examples = item.inComments ? [] : firstExamples(written, alone);
  const severalGrids = hasSeveralGrids(item.examples.map((example) => example.spot));
  const places = Math.max(item.count, item.examples.length);
  const facts = [
    replaces(item)
      ? item.overwrites === null
        ? text("plan.mayOverwrite")
        : item.overwrites < item.count
          ? counted("plan.overwrites", item.overwrites)
          : text("plan.overwritesAll")
      : null,
    item.hidden > 0 ? counted("plan.hidden", item.hidden) : null,
    item.addedAt === "end" || item.addedAt === "above-total"
      ? text(`plan.addedAt.${item.addedAt}`)
      : null,
  ].filter((fact) => fact !== null);
  const where = placeText(item, workbench);

  const body = (
    <span className="flex min-w-0 flex-1 flex-col gap-1 text-ui-sm">
      <span className="text-ui-base font-medium break-words text-foreground">
        {action(item, item.count, item.exact)}
        {documentTitle ? (
          <span className="font-normal text-foreground-subtle"> · {documentTitle}</span>
        ) : null}
      </span>
      {item.danger ? (
        <span className="text-warning-surface-foreground">
          {text(
            item.danger === "remove" && item.action === "remove"
              ? "danger.removeWhole"
              : `danger.${item.danger}`,
          )}
        </span>
      ) : null}
      {item.text ? <span className="break-words text-foreground">{item.text}</span> : null}
      {/* AI 写的那句话可能漏说，会改哪些列由程序写全。 */}
      {where ? <span className="font-medium break-words text-foreground">{where}</span> : null}
      {item.how === null ? null : (
        <span className="break-words whitespace-pre-wrap text-foreground">
          {text("plan.how", { how: item.how })}
        </span>
      )}
      {facts.length > 0 ? (
        <span className="text-foreground-subtle">{facts.join(" · ")}</span>
      ) : null}
      {item.how === null ? null : (
        <span className="text-foreground-subtle">
          {text(examples.length > 0 ? "plan.samples" : "plan.later")}
        </span>
      )}
    </span>
  );

  return (
    <div className="flex min-w-0 flex-col gap-2">
      {onTick ? (
        <label className="-mx-1.5 flex cursor-pointer items-start gap-2 rounded-lg px-1.5 py-1 hover:bg-hover">
          <Checkbox
            className="mt-1"
            checked={ticked}
            data-testid={testId(TID_ASSISTANT_CHOICE, item.id)}
            onCheckedChange={(checked) => onTick(checked === true)}
          />
          {body}
        </label>
      ) : (
        body
      )}
      {examples.length > 0 ? (
        <ul
          className={cn(
            "flex min-w-0 flex-col gap-2 border-l-2 border-border pl-2.5",
            onTick && "ml-6",
          )}
        >
          {examples.map((example, index) => (
            <li key={index} className="flex min-w-0 flex-col gap-0.5">
              <span className="text-ui-sm break-words text-foreground-subtle">
                {spot(example.spot, severalGrids)}
              </span>
              <ChangeValues
                before={example.before}
                after={example.after}
                removed={item.action === "remove"}
                later={item.how !== null}
              />
            </li>
          ))}
        </ul>
      ) : null}
      {places > examples.length && !item.inComments && item.action !== "sort" ? (
        <Button
          type="button"
          variant="outline"
          className={cn("self-start", onTick && "ml-6")}
          aria-haspopup="dialog"
          data-testid={TID_ASSISTANT_PLAN_ALL}
          onClick={() => setListing(true)}
        >
          {text(isRows(item) ? "plan.showAllRows" : "plan.showAll", { count: count(places) })}
        </Button>
      ) : null}
      <PlanItemDialog item={item} open={listing} onClose={() => setListing(false)} />
    </div>
  );
}

const isRows = ({ action, grid }: AssistantPlanItem) =>
  action === "add-rows" || (action === "remove" && grid !== null);

/** 每一列都要露面：只看前几处的话，后面几列会改成什么就看不到。 */
function firstExamples(examples: readonly Example[], alone: boolean): Example[] {
  const columns = new Map<string, Example>();
  for (const example of examples) {
    const column = ("column" in example.spot && example.spot.column) || "";
    if (!columns.has(column)) columns.set(column, example);
  }
  const few = alone ? EXAMPLES.alone : EXAMPLES.among;
  return columns.size > 1 ? [...columns.values()].slice(0, MAX_COLUMNS) : examples.slice(0, few);
}

/** 删除另有说明，不再写一遍“会被换掉”。 */
function replaces(item: AssistantPlanItem) {
  return item.danger !== "remove" && item.action !== "remove" && item.overwrites !== 0;
}

/** 在哪张表、会写哪些列。没有列的（删行、排序）只写是哪张表。 */
export function placeText(
  { action, grid, columns }: Pick<AssistantPlanItem, "action" | "grid" | "columns">,
  { text, list }: WorkbenchText,
): string | null {
  if (columns.length === 0) return grid ? text("plan.grid", { grid }) : null;
  const id = action === "add-rows" ? "plan.fills" : "plan.columns";
  return text(grid ? `${id}In` : id, { grid: grid ?? "", columns: list(columns) });
}
