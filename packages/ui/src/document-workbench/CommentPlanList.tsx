import type { AssistantCommentPlan, AssistantDocument } from "@mcode/shared";
import { PanelChip } from "@/panel-kit/index.js";
import { useWorkbenchText } from "./workbenchText.js";

/** 不动的一条为什么不动；会处理的为 null。模型一样也没打算做的，也是不动。 */
function useWhyUntouched() {
  const { text } = useWorkbenchText();
  return ({ skipped, why, change, reply, resolve }: AssistantCommentPlan): string | null => {
    if (skipped) return text(`comments.skipped.${skipped}`);
    if (change !== null || reply !== null || resolve) return null;
    return why ?? text("comments.skipped.no-action");
  };
}

/** 逐条列出每条评论打算怎么处理，不处理的也列，并写明原因。 */
export function CommentPlanList({
  comments,
  documents,
}: {
  comments: readonly AssistantCommentPlan[];
  documents: readonly AssistantDocument[];
}) {
  const { text, count, documentTitle } = useWorkbenchText();
  const whyUntouched = useWhyUntouched();
  const skipped = comments.filter((comment) => whyUntouched(comment) !== null).length;
  const titleId =
    skipped > 0
      ? "comments.titleSkipped"
      : comments.length === 1
        ? "comments.titleOne"
        : "comments.title";
  const several = new Set(comments.map((comment) => comment.document)).size > 1;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <h4 className="text-ui-sm font-medium text-foreground">
        {text(titleId, {
          total: count(comments.length),
          handled: count(comments.length - skipped),
          skipped: count(skipped),
        })}
      </h4>
      <ol className="flex min-w-0 flex-col divide-y divide-border rounded-lg border border-border">
        {comments.map((comment) => (
          <li key={comment.id} className="flex min-w-0 flex-col gap-1 px-2.5 py-2 text-ui-sm">
            <p className="break-words text-foreground">
              {comment.author ? (
                <span className="text-foreground-subtle">
                  {text("comments.author", { name: comment.author })}
                </span>
              ) : null}
              {comment.text}
            </p>
            {comment.quote || several ? (
              <p className="line-clamp-2 break-words text-foreground-subtle">
                {[
                  several ? documentTitle(documents, comment.document) : null,
                  comment.quote ? text("comments.quote", { quote: comment.quote }) : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            ) : null}
            {whyUntouched(comment) ? (
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <PanelChip>{text("comments.untouched")}</PanelChip>
                <span className="min-w-0 break-words text-foreground-subtle">
                  {whyUntouched(comment)}
                </span>
              </div>
            ) : (
              <dl className="flex min-w-0 flex-col gap-0.5">
                {comment.change === null ? null : (
                  <PlanLine label={text("comments.change")} value={comment.change} />
                )}
                {comment.reply === null ? null : (
                  <PlanLine label={text("comments.reply")} value={comment.reply} />
                )}
                {comment.resolve ? (
                  <PlanLine label={text("comments.then")} value={text("comments.resolve")} />
                ) : null}
              </dl>
            )}
          </li>
        ))}
      </ol>
    </div>
  );
}

function PlanLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex min-w-0 gap-2">
      <dt className="shrink-0 text-foreground-subtle">{label}</dt>
      <dd className="min-w-0 flex-1 break-words whitespace-pre-wrap text-foreground">{value}</dd>
    </div>
  );
}
