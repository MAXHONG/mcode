import { InboxIcon, LoaderCircleIcon, TriangleAlertIcon } from "lucide-react";
import type { ReactNode } from "react";
import { TID_INBOX_LIST } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelEmpty, PanelNotice } from "@/panel-kit/index.js";
import { effectiveCategory, InboxFilterBar } from "./InboxFilterBar.js";
import { InboxIssueText } from "./InboxIssueText.js";
import { InboxItemDetail } from "./InboxItemDetail.js";
import { InboxItemList } from "./InboxItemList.js";
import { useInboxMemory } from "./inboxMemory.js";
import { useInboxPage } from "./inboxContext.js";
import { useInboxText } from "./inboxText.js";
import { DEFAULT_INBOX_FILTERS, useInboxItems } from "./useInboxItems.js";
import { useSelectionFocus } from "./useSelectionFocus.js";

/** 左边列表、右边这件事。窄的时候一次只显示一栏。 */
export function InboxMessagesTab({ active }: { active: boolean }) {
  const { intl } = useMcodeIntl();
  const text = useInboxText();
  const { hasModel } = useInboxPage();
  const [stored, setFilters] = useInboxMemory("filters", DEFAULT_INBOX_FILTERS);
  const [selectedId, setSelectedId] = useInboxMemory("item", null);
  const focus = useSelectionFocus(selectedId);
  const filters = { ...stored, category: effectiveCategory(stored, hasModel) };
  const list = useInboxItems(filters, active);

  const showNext = (finishedId: string) => {
    const items = list.data?.items ?? [];
    const index = items.findIndex((item) => item.id === finishedId);
    const next = index < 0 ? null : (items[index + 1] ?? items[index - 1] ?? null);
    // 列表看得见才直接打开下一件；窄屏回到列表，让用户自己选。
    const wide = focus.list.current?.offsetParent != null;
    focus.leaving.current = { id: finishedId, next: next?.id ?? null };
    // 请求要一会儿，用户可能已经打开了别的，那时不能把他带走。
    setSelectedId((current) => (current === finishedId ? (wide && next?.id) || null : current));
  };

  return (
    <>
      <div
        ref={focus.list}
        tabIndex={-1}
        data-testid={TID_INBOX_LIST}
        className={cn(
          "outline-none flex min-h-0 min-w-0 flex-1 flex-col @3xl/inbox:w-88 @3xl/inbox:flex-none @3xl/inbox:border-r @3xl/inbox:border-border @5xl/inbox:w-96",
          selectedId && "@max-3xl/inbox:hidden",
        )}
      >
        <InboxFilterBar filters={filters} onChange={setFilters} />
        {filters.view === "open" ? <ListNotes /> : null}
        {list.issue && list.data ? (
          <PanelNotice tone="warning" className="mx-3 mb-2 shrink-0" role="status">
            {text("list.stale")}
            <InboxIssueText issue={list.issue} />
          </PanelNotice>
        ) : null}
        {list.data ? (
          <InboxItemList
            result={list.data}
            filters={filters}
            loading={list.loading}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onLoadMore={list.loadMore}
          />
        ) : list.issue ? (
          <PanelEmpty icon={TriangleAlertIcon} title={text("list.loadFailed")}>
            <p className="text-ui-sm text-foreground-subtle">
              <InboxIssueText issue={list.issue} />
            </p>
            <Button
              type="button"
              variant="outline"
              size="lg"
              className="mt-1"
              onClick={() => void list.refresh()}
            >
              {intl.formatMessage({ id: "common.retry" })}
            </Button>
          </PanelEmpty>
        ) : (
          <p className="m-auto text-ui-sm text-foreground-subtle" role="status">
            {intl.formatMessage({ id: "common.loading" })}
          </p>
        )}
        <RemoteNote />
      </div>
      <div
        ref={focus.detail}
        role="region"
        aria-label={text("detail.region")}
        tabIndex={-1}
        className={cn(
          "min-h-0 min-w-0 flex-1 flex-col outline-none",
          selectedId ? "flex" : "hidden @3xl/inbox:flex",
        )}
      >
        {selectedId ? (
          <InboxItemDetail
            key={selectedId}
            itemId={selectedId}
            active={active}
            onClose={() => setSelectedId(null)}
            onFinished={showNext}
          />
        ) : (
          <PanelEmpty icon={InboxIcon} title={text("detail.none")} />
        )}
      </div>
    </>
  );
}

/** 列表上面的说明：没有模型、次数用完、正在整理。一次只说一条。 */
function ListNotes() {
  const text = useInboxText();
  const { hasModel, remote, overview, chooseModel, showTab } = useInboxPage();
  if (!hasModel) {
    return (
      <Note
        action={
          remote ? null : <NoteButton onClick={chooseModel}>{text("list.chooseModel")}</NoteButton>
        }
      >
        {text("list.rulesOnly")}
      </Note>
    );
  }
  if (overview.requestsToday >= overview.settings.dailyRequestLimit) {
    return (
      <Note
        action={
          remote ? null : (
            <NoteButton onClick={() => showTab("settings")}>{text("list.changeLimit")}</NoteButton>
          )
        }
      >
        {text("list.limitReached")}
      </Note>
    );
  }
  if (overview.processing === 0) return null;
  return (
    <Note>
      <LoaderCircleIcon
        className="mr-1.5 inline size-3.5 animate-spin motion-reduce:animate-none"
        aria-hidden="true"
      />
      {text("list.processing", { count: overview.processing })}
    </Note>
  );
}

function Note({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-2 px-4 pb-2 text-ui-sm text-foreground-subtle">
      <span role="status">{children}</span>
      {action}
    </div>
  );
}

function NoteButton({ children, onClick }: { children: string; onClick: () => void }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="px-0 text-ui-sm text-foreground underline underline-offset-2"
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function RemoteNote() {
  const text = useInboxText();
  const { remote } = useInboxPage();
  if (!remote) return null;
  return (
    <p className="shrink-0 border-t border-border px-4 py-2 text-ui-sm text-foreground-subtle">
      {text("list.remoteNote")}
    </p>
  );
}
