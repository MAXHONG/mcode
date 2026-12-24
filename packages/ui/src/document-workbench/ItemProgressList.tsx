import { CheckIcon, MinusIcon, TriangleAlertIcon, Undo2Icon } from "lucide-react";
import type { AssistantDocument, AssistantItemProgress } from "@mcode/shared";
import { placeText } from "./PlanItemView.js";
import { useWorkbenchText, type WorkbenchText } from "./workbenchText.js";

type Outcome = "done" | "partial" | "declined" | "undone" | "open";

/** 用户自己不要做的，不算没做成。 */
const isDeclined = ({ missed, applied, ready, unknown, undone }: AssistantItemProgress) =>
  applied + ready + unknown + undone === 0 &&
  missed.length > 0 &&
  missed.every(({ reason }) => reason === "declined");

function outcomeOf(item: AssistantItemProgress): Outcome {
  if (isDeclined(item)) return "declined";
  const failed = item.missed.some(({ reason }) => reason !== "declined" && reason !== "left-out");
  if (failed || item.unknown > 0) return "partial";
  if (item.ready > 0) return "open";
  return item.applied === 0 && item.undone > 0 ? "undone" : "done";
}

/** 一项做了多少、没做多少、为什么，全部按核对结果写。 */
function outcomeLines(item: AssistantItemProgress, workbench: WorkbenchText): string[] {
  const { text, counted, did, whyMissed } = workbench;
  const { applied, undone, unknown, ready, missed } = item;
  if (isDeclined(item)) return [text("result.itemDeclined")];
  const nothingDone = applied + undone + unknown + ready === 0;
  return [
    applied > 0 ? did(item, applied) : null,
    undone > 0 ? counted("result.undone", undone) : null,
    unknown > 0 ? counted("result.unknown", unknown) : null,
    ready > 0
      ? ready === item.total
        ? text("change.state.ready")
        : counted("result.itemReady", ready)
      : null,
    ...missed.map(({ reason, count }) => {
      if (reason === "left-out") return counted("result.itemLeftOut", count);
      const values = { reason: whyMissed(item.action, reason) };
      return nothingDone && missed.length === 1
        ? text("result.itemAllMissed", values)
        : counted("result.itemMissed", count, values);
    }),
  ].filter((line) => line !== null);
}

/** 按当初同意的计划逐项写：哪件事做了多少，哪件没做、为什么。 */
export function ItemProgressList({
  items,
  documents,
  headline = null,
  withPlaces = false,
}: {
  items: readonly AssistantItemProgress[];
  documents: readonly AssistantDocument[];
  /** 上面已经写过的一句，这里不重复。 */
  headline?: string | null;
  /** 连同在哪张表、会写哪些列一起写。 */
  withPlaces?: boolean;
}) {
  const workbench = useWorkbenchText();
  const { action, documentTitle } = workbench;
  const several = new Set(items.map((item) => item.document)).size > 1;
  return (
    <ul className="flex min-w-0 flex-col gap-2 text-ui-sm">
      {items.map((item) => {
        const place = withPlaces ? placeText(item, workbench) : null;
        return (
          <li key={item.id} className="flex min-w-0 items-start gap-2">
            <OutcomeIcon outcome={outcomeOf(item)} />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <p className="break-words text-foreground">
                {item.text || action(item, item.total)}
                {several ? (
                  <span className="text-foreground-subtle">
                    {" · "}
                    {documentTitle(documents, item.document)}
                  </span>
                ) : null}
              </p>
              {place ? <p className="break-words text-foreground-subtle">{place}</p> : null}
              {outcomeLines(item, workbench)
                .filter((line) => line !== headline)
                .map((line, index) => (
                  <p key={index} className="break-words text-foreground-subtle">
                    {line}
                  </p>
                ))}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** 情况都写在旁边的字里，图标只帮着扫一眼。 */
function OutcomeIcon({ outcome }: { outcome: Outcome }) {
  const className = "mt-1 size-3.5 shrink-0";
  if (outcome === "done")
    return <CheckIcon className={`${className} text-foreground`} aria-hidden="true" />;
  if (outcome === "partial")
    return (
      <TriangleAlertIcon
        className={`${className} text-warning-surface-foreground`}
        aria-hidden="true"
      />
    );
  if (outcome === "undone")
    return <Undo2Icon className={`${className} text-foreground-subtle`} aria-hidden="true" />;
  if (outcome === "declined")
    return <MinusIcon className={`${className} text-foreground-subtle`} aria-hidden="true" />;
  return (
    <span className="mt-1 flex size-3.5 shrink-0 items-center justify-center" aria-hidden="true">
      <span className="size-1.5 rounded-full bg-foreground-subtle" />
    </span>
  );
}
