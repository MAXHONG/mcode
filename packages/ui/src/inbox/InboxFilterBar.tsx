import type { InboxOverview } from "@mcode/shared";
import { INBOX_LIMITS } from "@mcode/shared";
import {
  TID_INBOX_FILTER_ACCOUNT,
  TID_INBOX_FILTER_CATEGORY,
  TID_INBOX_FILTER_VIEW,
  TID_INBOX_SEARCH,
  testId,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { SettingsSearchInput } from "@/settings/SettingsSearchInput.js";
import { InboxAccountSelect } from "./InboxAccountSelect.js";
import { useInboxFormats } from "./inboxFormat.js";
import { useInboxPage } from "./inboxContext.js";
import { useInboxText } from "./inboxText.js";
import type { InboxCategoryFilter, InboxFilters } from "./useInboxItems.js";

const VIEWS: ReadonlyArray<InboxFilters["view"]> = ["open", "snoozed", "finished"];
const AI_FILTERS: readonly InboxCategoryFilter[] = ["all", "reply", "action", "info", "other"];
const RULE_FILTERS: readonly InboxCategoryFilter[] = ["mine", "rest"];

/** 有没有模型决定能按什么分；换了之后原来选的分类可能不存在了。 */
export function effectiveCategory(
  filters: InboxFilters,
  hasModel: boolean,
): InboxFilters["category"] {
  if (filters.view !== "open") return "all";
  const allowed = hasModel ? AI_FILTERS : RULE_FILTERS;
  return allowed.includes(filters.category) ? filters.category : allowed[0]!;
}

function countOf(counts: InboxOverview["counts"], filter: InboxCategoryFilter): number | null {
  switch (filter) {
    case "all":
      return null;
    case "mine":
      return counts.reply + counts.action;
    case "rest":
      return counts.info + counts.other;
    default:
      return counts[filter];
  }
}

export function InboxFilterBar({
  filters,
  onChange,
}: {
  filters: InboxFilters;
  onChange: (filters: InboxFilters) => void;
}) {
  const { intl } = useMcodeIntl();
  const text = useInboxText();
  const formats = useInboxFormats();
  const { overview, hasModel } = useInboxPage();
  const searchLabel = text("list.search");
  const category = effectiveCategory(filters, hasModel);
  // 数量是全部账号合计的，按账号筛选时对不上，就不显示。
  const counts = filters.accountId === null ? overview.counts : null;

  return (
    <div className="flex shrink-0 flex-col gap-2 px-3 pt-3 pb-2">
      <div className="flex items-center gap-2">
        <SettingsSearchInput
          containerClassName="min-w-0 flex-1"
          className="h-8 rounded-lg compact-web:text-mobile-input-safe"
          data-testid={TID_INBOX_SEARCH}
          value={filters.query}
          maxLength={INBOX_LIMITS.maxQueryChars}
          onChange={(event) => onChange({ ...filters, query: event.target.value })}
          onClear={() => onChange({ ...filters, query: "" })}
          clearLabel={intl.formatMessage({ id: "settings.search.clear" })}
          placeholder={searchLabel}
          aria-label={searchLabel}
        />
        {overview.accounts.length > 1 ? (
          <InboxAccountSelect
            allowAny
            className="w-32 min-w-0 shrink-0"
            value={filters.accountId}
            testId={TID_INBOX_FILTER_ACCOUNT}
            onChange={(accountId) => onChange({ ...filters, accountId })}
          />
        ) : null}
      </div>
      <div className="flex flex-wrap gap-1" role="group" aria-label={text("list.view")}>
        {VIEWS.map((view) => (
          <FilterPill
            key={view}
            selected={filters.view === view}
            testId={testId(TID_INBOX_FILTER_VIEW, view)}
            count={view === "snoozed" && counts?.snoozed ? formats.count(counts.snoozed) : null}
            onClick={() => onChange({ ...filters, view })}
          >
            {text(`view.${view}`)}
          </FilterPill>
        ))}
      </div>
      {filters.view === "open" ? (
        <div
          className="flex flex-wrap gap-x-1 gap-y-0.5 border-t border-border pt-2"
          role="group"
          aria-label={text("list.category")}
        >
          {(hasModel ? AI_FILTERS : RULE_FILTERS).map((value) => {
            const count = counts ? countOf(counts, value) : null;
            return (
              <FilterPill
                key={value}
                small
                selected={category === value}
                testId={testId(TID_INBOX_FILTER_CATEGORY, value)}
                count={count ? formats.count(count) : null}
                onClick={() => onChange({ ...filters, category: value })}
              >
                {text(`category.${value}`)}
              </FilterPill>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

function FilterPill({
  selected,
  small = false,
  count,
  testId: id,
  onClick,
  children,
}: {
  selected: boolean;
  small?: boolean;
  count: string | null;
  testId: string;
  onClick: () => void;
  children: string;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size={small ? "sm" : "default"}
      aria-pressed={selected}
      data-testid={id}
      className={cn(
        small ? "text-ui-sm" : "font-medium",
        selected ? "bg-selected text-foreground hover:bg-selected" : "text-foreground-subtle",
      )}
      onClick={onClick}
    >
      {children}
      {count ? <span className="tabular-nums">{count}</span> : null}
    </Button>
  );
}
