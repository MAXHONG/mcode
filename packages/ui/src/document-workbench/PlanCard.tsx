import type { AssistantTask } from "@mcode/shared";
import { TID_ASSISTANT_ACCEPT, TID_ASSISTANT_DECLINE } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { CardShell } from "./CardShell.js";
import { CommentPlanList } from "./CommentPlanList.js";
import { planApproval, startLabelId, untickedItems, type PlanCardData } from "./planApproval.js";
import { PlanItemView } from "./PlanItemView.js";
import { PlanNotices, StartNotices } from "./PlanNotices.js";
import type { Ungranted } from "./useUngranted.js";
import { useTicks } from "./workbenchMemory.js";
import { useWorkbenchText } from "./workbenchText.js";

/** 动手之前给用户看的计划：会改哪几篇、改什么、多少处、怎么退回。 */
export function PlanCard({
  task,
  card,
  pending,
  onApprove,
  onDecline,
  onGrant,
  onOpenThread,
}: {
  task: AssistantTask;
  card: PlanCardData;
  pending: boolean;
  onApprove(): void;
  onDecline(): void;
  onGrant(ungranted: Ungranted): void;
  onOpenThread(threadId: string): void;
}) {
  const { text, action, documentTitle, list } = useWorkbenchText();
  const [ticked, setTicked] = useTicks(card);
  const approval = planApproval(card, ticked);
  const unticked = untickedItems(card, ticked);
  const targets = [...new Set(card.items.map((item) => item.document))];
  const titleOf = (document: number) => documentTitle(task.documents, document);
  const direct = card.items.filter((item) => item.danger === null);
  const separate = card.items.filter((item) => item.danger !== null);
  const itemsOf = (items: typeof card.items, tickable: boolean) =>
    items.map((item) => (
      <li key={item.id} className="min-w-0">
        <PlanItemView
          item={item}
          alone={card.items.length === 1}
          documentTitle={targets.length > 1 ? titleOf(item.document) : null}
          ticked={ticked.includes(item.id)}
          onTick={tickable ? (on) => setTicked(item.id, on) : null}
        />
      </li>
    ));

  return (
    <CardShell
      kind="plan"
      title={text("plan.title", { titles: list(targets.map(titleOf)) })}
      beforeActions={
        <>
          <StartNotices
            notices={card.notices}
            documents={task.documents}
            onGrant={onGrant}
            onOpenThread={onOpenThread}
          />
          {/* 勾选框可能在折叠的下面，没勾就点“开始”也不会做，在按钮旁说清楚。 */}
          {unticked.length > 0 ? (
            <p className="text-ui-sm font-medium break-words text-foreground" role="status">
              {approval.state === "nothing"
                ? text("approve.nothing")
                : text("plan.unticked", {
                    items: list(unticked.map((item) => action(item, item.count, item.exact))),
                  })}
            </p>
          ) : null}
        </>
      }
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            size="lg"
            disabled={pending}
            data-testid={TID_ASSISTANT_DECLINE}
            onClick={onDecline}
          >
            {text("plan.decline")}
          </Button>
          <Button
            type="button"
            size="lg"
            disabled={pending || (approval.state !== "ready" && approval.state !== "needs-grant")}
            data-testid={TID_ASSISTANT_ACCEPT}
            onClick={onApprove}
          >
            {text(startLabelId(approval))}
          </Button>
        </>
      }
    >
      {card.note ? (
        <p className="text-ui-base break-words whitespace-pre-wrap text-foreground">{card.note}</p>
      ) : null}
      {/* 回复发出去收不回来，原文要在最前面看到。 */}
      {card.comments.length > 0 ? (
        <CommentPlanList comments={card.comments} documents={task.documents} />
      ) : null}
      {direct.length > 0 ? (
        <ul className="flex min-w-0 flex-col gap-3">{itemsOf(direct, false)}</ul>
      ) : null}
      {separate.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-2">
          <h4 className="text-ui-sm text-foreground-subtle">{text("plan.separate")}</h4>
          <ul className="flex min-w-0 flex-col gap-3">{itemsOf(separate, true)}</ul>
        </div>
      ) : null}
      <PlanNotices notices={card.notices} documents={task.documents} sources={card.sources} />
    </CardShell>
  );
}
