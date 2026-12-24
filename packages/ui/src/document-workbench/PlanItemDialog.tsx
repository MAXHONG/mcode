import { useMemo, useRef } from "react";
import type { AssistantChange, AssistantPlanItem } from "@mcode/shared";
import { TID_ASSISTANT_PLAN_CHANGES } from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { captureFocusOrigin, returnFocus, type FocusOrigin } from "@/panel-kit/index.js";
import { CARD_FOCUS_CLASS } from "./cardFocus.js";
import { ChangeSearch, useChangeFinder } from "./ChangeFinder.js";
import { ChangeValues } from "./ChangeValues.js";
import { useAssistantChanges } from "./useAssistantChanges.js";
import { useWorkbenchText } from "./workbenchText.js";

/** 计划里的例子没有状态，从服务读来的才有：有的现在就知道写不了。 */
type Listed = AssistantPlanItem["examples"][number] &
  Partial<Pick<AssistantChange, "state" | "reason">>;

/** 同意之前，把一项里的每一处都看一遍。 */
export function PlanItemDialog({
  item,
  open,
  onClose,
}: {
  item: AssistantPlanItem;
  open: boolean;
  onClose(): void;
}) {
  const origin = useRef<FocusOrigin | null>(null);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        className="flex max-h-[calc(100dvh-2rem)] flex-col sm:max-w-2xl"
        data-testid={TID_ASSISTANT_PLAN_CHANGES}
        onOpenAutoFocus={() => {
          origin.current = captureFocusOrigin();
        }}
        onCloseAutoFocus={() => returnFocus(origin.current)}
      >
        <PlanItemContent item={item} />
      </DialogContent>
    </Dialog>
  );
}

function PlanItemContent({ item }: { item: AssistantPlanItem }) {
  const { intl } = useMcodeIntl();
  const { text, count, action, spot, whyMissed } = useWorkbenchText();
  // 卡片上已经是全部时不用再读一次。
  const complete = item.examples.length >= item.count;
  const { data, issue, refresh } = useAssistantChanges(complete ? null : { itemId: item.id });
  const changes = useMemo<readonly Listed[]>(
    () => (complete ? item.examples : (data ?? [])),
    [complete, data, item.examples],
  );
  const finder = useChangeFinder(changes);
  const loaded = complete || data !== null;
  return (
    <>
      <DialogHeader>
        <DialogTitle className="pr-8">{action(item, item.count, item.exact)}</DialogTitle>
        <DialogDescription className="break-words">
          {item.how === null ? item.text : text("plan.how", { how: item.how })}
        </DialogDescription>
      </DialogHeader>
      {finder.canSearch ? (
        <ChangeSearch
          query={finder.query}
          searching={finder.searching}
          found={finder.found.length}
          onChange={finder.setQuery}
        />
      ) : null}
      <div className={cn("-mx-1 min-h-24 flex-1 overflow-y-auto px-1", CARD_FOCUS_CLASS)}>
        {!loaded ? (
          <p className="py-6 text-center text-ui-sm text-foreground-subtle" role="status">
            {issue ? text("changes.failed") : intl.formatMessage({ id: "common.loading" })}
            {issue ? (
              <Button
                type="button"
                variant="outline"
                className="ml-2"
                onClick={() => void refresh()}
              >
                {intl.formatMessage({ id: "common.retry" })}
              </Button>
            ) : null}
          </p>
        ) : finder.found.length === 0 ? (
          <p className="py-6 text-center text-ui-sm text-foreground-subtle">
            {text(finder.searching ? "changes.noMatch" : "changes.none")}
          </p>
        ) : (
          <>
            <ul className="flex min-w-0 flex-col divide-y divide-border rounded-xl border border-border">
              {finder.visible.map((change, index) => (
                <li key={index} className="flex min-w-0 flex-col gap-1 px-3 py-2">
                  <span className="text-ui-sm break-words text-foreground-subtle">
                    {spot(change.spot, finder.severalGrids)}
                  </span>
                  {change.state === "skipped" ? (
                    <span className="text-ui-sm break-words text-warning-surface-foreground">
                      {text("plan.wontDo", {
                        reason: whyMissed(item.action, change.reason ?? null),
                      })}
                    </span>
                  ) : (
                    <ChangeValues
                      before={change.before}
                      after={change.after}
                      removed={item.action === "remove"}
                      later={item.how !== null}
                    />
                  )}
                </li>
              ))}
            </ul>
            {finder.left > 0 ? (
              <Button
                type="button"
                variant="ghost"
                size="lg"
                className="mt-2 w-full text-foreground-subtle"
                onClick={finder.showMore}
              >
                {text("changes.more", { count: count(finder.left) })}
              </Button>
            ) : null}
          </>
        )}
      </div>
    </>
  );
}
