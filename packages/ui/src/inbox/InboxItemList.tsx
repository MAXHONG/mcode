import { useRef, type KeyboardEvent } from "react";
import { InboxIcon, SearchXIcon } from "lucide-react";
import type { InboxItemSummary, InboxListResult } from "@mcode/shared";
import { TID_INBOX_ITEM, TID_INBOX_LOAD_MORE, testId } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { PanelChip, PanelEmpty, type PanelTone } from "@/panel-kit/index.js";
import { isFirstReceive, isIncomplete } from "./InboxAccounts.js";
import { useInboxFormats } from "./inboxFormat.js";
import { useInboxPage } from "./inboxContext.js";
import {
  type InboxText,
  noTextId,
  statusTextId,
  useCategoryName,
  useConversationTitle,
  useInboxText,
} from "./inboxText.js";
import type { InboxFilters } from "./useInboxItems.js";

export function InboxItemList({
  result,
  filters,
  loading,
  selectedId,
  onSelect,
  onLoadMore,
}: {
  result: InboxListResult;
  filters: InboxFilters;
  loading: boolean;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onLoadMore: () => void;
}) {
  const text = useInboxText();
  const { overview, remote } = useInboxPage();
  const list = useRef<HTMLUListElement>(null);

  // 上下键在事项之间移动，Tab 键仍然可以逐个走。
  const moveFocus = (event: KeyboardEvent) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = [
      ...(list.current?.querySelectorAll<HTMLElement>("button[data-item-id]") ?? []),
    ];
    const index = buttons.indexOf(document.activeElement as HTMLElement);
    const next = buttons[index + (event.key === "ArrowDown" ? 1 : -1)];
    if (index < 0 || !next) return;
    event.preventDefault();
    next.focus();
  };

  if (result.items.length === 0) {
    const searching = filters.query.trim().length > 0;
    return (
      <PanelEmpty
        icon={searching ? SearchXIcon : InboxIcon}
        title={text(searching ? "list.noMatch" : `list.empty.${filters.view}`)}
        description={
          searching || filters.view !== "open"
            ? undefined
            : text(
                overview.accounts.some(isIncomplete)
                  ? "list.empty.incomplete"
                  : overview.accounts.some(isFirstReceive)
                    ? "list.empty.first"
                    : remote
                      ? "list.empty.openRemote"
                      : "list.empty.openDescription",
              )
        }
      />
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2" aria-busy={loading}>
      <ul ref={list} className="flex flex-col gap-0.5" onKeyDown={moveFocus}>
        {result.items.map((item) => (
          <li key={item.id}>
            <InboxListItem
              item={item}
              showCategory={filters.view === "open" && filters.category === "all"}
              active={item.id === selectedId}
              onSelect={onSelect}
            />
          </li>
        ))}
      </ul>
      {result.items.length < result.total ? (
        <Button
          type="button"
          variant="ghost"
          size="lg"
          className="mt-1 w-full text-foreground-subtle"
          disabled={loading}
          data-testid={TID_INBOX_LOAD_MORE}
          onClick={onLoadMore}
        >
          {text("list.more", { count: result.total - result.items.length })}
        </Button>
      ) : null}
    </div>
  );
}

function InboxListItem({
  item,
  showCategory,
  active,
  onSelect,
}: {
  item: InboxItemSummary;
  showCategory: boolean;
  active: boolean;
  onSelect: (id: string) => void;
}) {
  const text = useInboxText();
  const titleOf = useConversationTitle();
  const formats = useInboxFormats();
  const { hasModel, overview, productName } = useInboxPage();
  const categoryName = useCategoryName(hasModel);
  const { conversation, preview } = item;
  const product = productName(conversation.connectorId);
  const state = itemState(item, text, formats.moment);
  const chips = [
    ...(showCategory ? [{ label: categoryName(item.category), tone: "neutral" as PanelTone }] : []),
    ...(state ? [state] : []),
  ];
  const facts = [
    overview.accounts.length > 1 ? product : null,
    item.todos.length > 0 ? text("list.todos", { count: item.todos.length }) : null,
  ].filter((fact) => fact !== null);

  return (
    <button
      type="button"
      data-testid={testId(TID_INBOX_ITEM, item.id)}
      data-item-id={item.id}
      aria-current={active ? "true" : undefined}
      onClick={() => onSelect(item.id)}
      className={cn(
        "flex w-full flex-col gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
        active ? "border-border bg-selected" : "border-transparent hover:bg-hover",
      )}
    >
      <span className="flex w-full items-center gap-2">
        {item.unread ? (
          <span
            role="img"
            aria-label={text("list.unread")}
            className="size-[7px] shrink-0 rounded-full bg-icon-blue"
          />
        ) : null}
        <span
          className={cn(
            "min-w-0 flex-1 truncate text-ui-base text-foreground",
            item.unread ? "font-semibold" : "font-medium",
          )}
        >
          {titleOf(conversation)}
        </span>
        <span className="shrink-0 text-ui-sm tabular-nums text-foreground-subtle">
          {formats.brief(item.lastMessageAt)}
        </span>
      </span>
      <span className="line-clamp-2 text-ui-sm [overflow-wrap:anywhere] text-foreground-subtle">
        {item.summary ?? (
          <>
            {conversation.kind === "group" && preview.senderName
              ? text("list.sender", { name: preview.senderName })
              : null}
            {preview.text || text(noTextId(preview), { product })}
          </>
        )}
      </span>
      {chips.length + facts.length > 0 ? (
        <span className="flex w-full flex-wrap items-center gap-x-1.5 gap-y-1">
          {chips.map((chip) => (
            <PanelChip key={chip.label} tone={chip.tone}>
              {chip.label}
            </PanelChip>
          ))}
          {facts.length > 0 ? (
            <span className="min-w-0 truncate text-ui-sm text-foreground-subtle">
              {facts.join(" · ")}
            </span>
          ) : null}
        </span>
      ) : null}
    </button>
  );
}

/** 一件事同时只说一种状态，发送结果最要紧。 */
function itemState(
  item: InboxItemSummary,
  text: InboxText,
  moment: (timestamp: number) => string,
): { label: string; tone: PanelTone } | null {
  if (item.send?.status === "unknown") return { label: text("send.unknown.chip"), tone: "warning" };
  if (item.send?.status === "sending") {
    return { label: text("send.sending.chip"), tone: "progress" };
  }
  if (item.status === "snoozed" && item.snoozedUntil !== null) {
    return {
      label: text("list.snoozedUntil", { time: moment(item.snoozedUntil) }),
      tone: "neutral",
    };
  }
  const status = statusTextId(item.status);
  if (status) return { label: text(status), tone: "neutral" };
  if (item.send?.status === "failed") return { label: text("send.failed.chip"), tone: "danger" };
  if (item.draft === "ready") return { label: text("draft.chip.ready"), tone: "progress" };
  if (item.draft === "writing") return { label: text("draft.chip.writing"), tone: "progress" };
  return item.triage === "waiting" ? { label: text("list.waiting"), tone: "neutral" } : null;
}
