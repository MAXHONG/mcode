import { CircleCheckIcon, TriangleAlertIcon } from "lucide-react";
import type { AssistantCoverage } from "@mcode/shared";
import { TID_ASSISTANT_COVERAGE } from "@mcode/shared/test-ids";
import { coverageLines } from "./coverageText.js";
import { useWorkbenchText } from "./workbenchText.js";

/** 一篇文档读了多少。数字由程序按实际读到的记，不是 AI 说的；没读全的写明哪里没读到、为什么。 */
export function ReadingNote({
  title,
  coverage,
}: {
  /** 没有打开、又不知道叫什么的，为 null。 */
  title: string | null;
  coverage: AssistantCoverage;
}) {
  const workbench = useWorkbenchText();
  const [headline, ...details] = coverageLines(coverage, workbench);
  return (
    <div
      className="flex min-w-0 items-start gap-1.5 text-ui-sm text-foreground-subtle"
      data-testid={TID_ASSISTANT_COVERAGE}
      data-complete={coverage.complete}
    >
      <span className="mt-1 shrink-0" aria-hidden="true">
        {coverage.complete ? (
          <CircleCheckIcon className="size-3" />
        ) : (
          <TriangleAlertIcon className="size-3 text-warning" />
        )}
      </span>
      <div className="min-w-0 flex-1 break-words tabular-nums">
        {/* 对话留着，网页会换到别的文档，所以总要写明读的是哪一篇。 */}
        <p className="text-foreground">
          {title === null ? workbench.text("coverage.unopened") : workbench.title(title)}
        </p>
        <p>{headline}</p>
        {details.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </div>
    </div>
  );
}
