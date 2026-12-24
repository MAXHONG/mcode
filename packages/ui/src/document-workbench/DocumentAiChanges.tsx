import { useMemo, useState } from "react";
import type { AssistantChange } from "@mcode/shared";
import { TID_ASSISTANT_CHANGES } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { ChangeRow } from "./ChangeRow.js";
import type { DocumentAiChangesProps } from "./contract.js";
import { useAssistantChanges } from "./useAssistantChanges.js";
import { hasSeveralGrids, useWorkbenchText } from "./workbenchText.js";

const FIRST_CHANGES = 5;
const PAGE_SIZE = 50;

/** 真的动过文档的，和不知道动没动的；没有做的不列在这里。 */
const TOUCHED: ReadonlySet<AssistantChange["state"]> = new Set([
  "applied",
  "unknown",
  "undone",
  "sending",
]);

/** 资料库文档详情里的“AI 改过什么”，最近的在前。没有改过时不显示。 */
export function DocumentAiChanges({ libraryId }: DocumentAiChangesProps) {
  const { text, count, moment } = useWorkbenchText();
  const { data } = useAssistantChanges({ libraryId });
  const [limit, setLimit] = useState(FIRST_CHANGES);
  const changes = useMemo(() => (data ?? []).filter(({ state }) => TOUCHED.has(state)), [data]);
  if (changes.length === 0) return null;
  const visible = changes.slice(0, limit);
  const severalGrids = hasSeveralGrids(changes.map(({ spot }) => spot));
  return (
    <section
      className="flex min-w-0 flex-col gap-2"
      aria-label={text("history.changes")}
      data-testid={TID_ASSISTANT_CHANGES}
    >
      <h3 className="text-ui-base font-semibold text-foreground">{text("history.changes")}</h3>
      <ul className="flex min-w-0 flex-col divide-y divide-border rounded-xl border border-border">
        {visible.map((change) => (
          <li key={change.id} className="flex min-w-0 flex-col gap-0.5 px-3 py-2">
            {change.at === null ? null : (
              <span className="text-ui-sm text-foreground-subtle">{moment(change.at)}</span>
            )}
            <ChangeRow change={change} withGrid={severalGrids} />
          </li>
        ))}
      </ul>
      {visible.length < changes.length ? (
        <Button
          type="button"
          variant="ghost"
          className="self-start text-foreground-subtle"
          onClick={() => setLimit((value) => value + PAGE_SIZE)}
        >
          {text("changes.more", { count: count(changes.length - visible.length) })}
        </Button>
      ) : null}
    </section>
  );
}
