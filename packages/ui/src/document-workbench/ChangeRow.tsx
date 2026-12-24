import type { ReactNode } from "react";
import type { AssistantChange } from "@mcode/shared";
import { PanelChip, type PanelTone } from "@/panel-kit/index.js";
import { ChangeValues } from "./ChangeValues.js";
import { IssueNote } from "./IssueNote.js";
import { useWorkbenchText, type WorkbenchText } from "./workbenchText.js";

/** 改过、想退没退成的，原因写在下面。原值清掉的只是不能退了，不算。 */
export const isNotUndone = ({ state, reason }: AssistantChange): boolean =>
  state === "applied" && reason !== null && reason !== "original-cleared";

function stateOf(change: AssistantChange): { id: string; tone: PanelTone } {
  const { state, undoing } = change;
  switch (state) {
    case "applied":
      return isNotUndone(change)
        ? { id: "kept", tone: "warning" }
        : { id: "applied", tone: "neutral" };
    case "undone":
      return { id: "undone", tone: "neutral" };
    case "unknown":
      return { id: undoing ? "undoUnknown" : "unknown", tone: "warning" };
    case "sending":
      return { id: undoing ? "undoing" : "sending", tone: "progress" };
    case "ready":
      return { id: "ready", tone: "neutral" };
    case "not-applied":
    case "skipped":
      return { id: "notApplied", tone: "warning" };
  }
}

/** 在线表格按整行认，旁边的格子变了也会跳过；退回时改过的也可能是用户自己。 */
function changedText(change: AssistantChange, text: WorkbenchText["text"]): string {
  const isCell = change.spot.kind === "cell";
  if (isNotUndone(change)) return text(isCell ? "reason.changedLaterCell" : "reason.changedLater");
  return text(isCell ? "reason.changedCell" : "reason.changed-by-others");
}

function reasonText(
  change: AssistantChange,
  { text, reason, whyMissed }: WorkbenchText,
): string | null {
  // 平台说了具体原因时，不再写一句“没有接受”。
  if (change.reason === "refused" && change.issue) return null;
  if (change.reason === "changed-by-others") return changedText(change, text);
  if (change.action === "sort" && change.reason) return whyMissed("sort", change.reason);
  if (change.reason) return reason(change.reason, change.expects);
  if (change.shown !== null) return text("change.shown", { value: change.shown });
  return null;
}

const verbOf = ({ action, before, after }: AssistantChange) =>
  action === "set-values" && before && after === "" ? "clear" : action;

/** 逐处清单里的一行：在哪里、改前改后、现在怎样、为什么没做。 */
export function ChangeRow({
  change,
  withGrid,
  withState = true,
  leading,
}: {
  change: AssistantChange;
  withGrid: boolean;
  /** 外面已经写明都是同一种情况时不用再写。 */
  withState?: boolean;
  /** 行首的勾选框。 */
  leading?: ReactNode;
}) {
  const workbench = useWorkbenchText();
  const { text, spot } = workbench;
  const { id, tone } = stateOf(change);
  const reason = reasonText(change, workbench);
  return (
    <div className="flex min-w-0 items-start gap-2">
      {leading}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-start gap-2">
          <span className="min-w-0 flex-1 text-ui-sm break-words text-foreground-subtle">
            {[text(`verb.${verbOf(change)}`), spot(change.spot, withGrid)].join(" · ")}
          </span>
          {withState ? <PanelChip tone={tone}>{text(`change.state.${id}`)}</PanelChip> : null}
        </div>
        <ChangeValues
          before={change.before}
          after={change.after}
          removed={change.action === "remove"}
        />
        {reason ? <p className="text-ui-sm break-words text-foreground-subtle">{reason}</p> : null}
        {change.issue ? (
          <p className="text-ui-sm break-words text-foreground-subtle">
            <IssueNote issue={change.issue} connector={null} />
          </p>
        ) : null}
      </div>
    </div>
  );
}
