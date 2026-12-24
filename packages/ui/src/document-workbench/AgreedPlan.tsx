import { useId, useState } from "react";
import { ChevronRightIcon } from "lucide-react";
import type { AssistantTask } from "@mcode/shared";
import { TID_ASSISTANT_AGREED_PLAN } from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { ItemProgressList } from "./ItemProgressList.js";
import { useWorkbenchText } from "./workbenchText.js";

/** 开始以后计划卡片收走了，当初答应了什么、每项做到哪里仍然点得开。 */
export function AgreedPlan({ task }: { task: AssistantTask }) {
  const { text } = useWorkbenchText();
  const [open, setOpen] = useState(false);
  const contentId = useId();
  if (!task.plan) return null;
  return (
    <div
      className="flex min-w-0 flex-col items-start gap-2"
      data-testid={TID_ASSISTANT_AGREED_PLAN}
    >
      <button
        type="button"
        aria-expanded={open}
        aria-controls={contentId}
        className="flex items-center gap-1 rounded-sm text-ui-sm text-foreground-subtle outline-none hover:text-foreground"
        onClick={() => setOpen(!open)}
      >
        <ChevronRightIcon
          className={cn("size-3.5 shrink-0 transition-transform", open && "rotate-90")}
          aria-hidden="true"
        />
        {text("plan.agreed")}
      </button>
      {open ? (
        <div
          id={contentId}
          className="flex w-full min-w-0 flex-col gap-2 border-l-2 border-border pl-2.5"
        >
          {task.plan.note ? (
            <p className="text-ui-sm break-words whitespace-pre-wrap text-foreground">
              {task.plan.note}
            </p>
          ) : null}
          <ItemProgressList items={task.plan.items} documents={task.documents} withPlaces />
        </div>
      ) : null}
    </div>
  );
}
