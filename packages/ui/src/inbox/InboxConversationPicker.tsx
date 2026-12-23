import { useState, type ReactNode } from "react";
import { CheckIcon } from "lucide-react";
import { INBOX_LIMITS, type InboxConversation, type InboxConversationRef } from "@mcode/shared";
import { TID_INBOX_PICKER_ITEM, TID_INBOX_PICKER_SEARCH } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { cn } from "@/components/lib/utils.js";
import { SettingsSearchInput } from "@/settings/SettingsSearchInput.js";
import { InboxIssueText } from "./InboxIssueText.js";
import { useInboxPage } from "./inboxContext.js";
import { useConversationTitle, useInboxText } from "./inboxText.js";
import { useConversations } from "./useConversations.js";

/** 在弹窗里选会话。选中的由调用方保管，搜索换了也不会丢。 */
export function InboxConversationPicker({
  accountId,
  selected,
  onToggle,
}: {
  accountId: string | null;
  selected: ReadonlySet<string>;
  onToggle: (conversation: InboxConversationRef) => void;
}) {
  const { intl } = useMcodeIntl();
  const text = useInboxText();
  const titleOf = useConversationTitle();
  const { service, overview, productName } = useInboxPage();
  const [query, setQuery] = useState("");
  const list = useConversations(service, { show: "all", accountId, query });
  const label = text("conversations.search");
  const showProduct = accountId === null && overview.accounts.length > 1;
  const detail = (conversation: InboxConversation) =>
    [
      showProduct ? productName(conversation.connectorId) : null,
      text(`conversation.kind.${conversation.kind}`),
      conversation.unreadable ? text("conversations.unreadable.short") : null,
    ]
      .filter((part) => part !== null)
      .join(" · ");

  return (
    <div className="flex flex-col gap-2">
      <SettingsSearchInput
        className="h-8 rounded-lg compact-web:text-mobile-input-safe"
        value={query}
        maxLength={INBOX_LIMITS.maxQueryChars}
        onChange={(event) => setQuery(event.target.value)}
        onClear={() => setQuery("")}
        clearLabel={intl.formatMessage({ id: "settings.search.clear" })}
        placeholder={label}
        aria-label={label}
        data-testid={TID_INBOX_PICKER_SEARCH}
      />
      <div className="max-h-52 overflow-y-auto rounded-xl border border-border bg-card p-1">
        {list.data ? (
          list.data.items.length > 0 ? (
            <ul className="flex flex-col gap-0.5">
              {list.data.items.map((conversation) => {
                const active = selected.has(conversation.id);
                return (
                  <li key={conversation.id}>
                    <button
                      type="button"
                      aria-pressed={active}
                      data-testid={TID_INBOX_PICKER_ITEM}
                      className={cn(
                        "flex w-full items-baseline gap-2 rounded-lg px-2.5 py-1.5 text-left text-ui-base text-foreground outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
                        active ? "bg-selected" : "hover:bg-hover",
                      )}
                      onClick={() => onToggle(conversation)}
                    >
                      <CheckIcon
                        className={cn("size-3.5 shrink-0 self-center", !active && "invisible")}
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1 truncate">{titleOf(conversation)}</span>
                      <span
                        className={cn("shrink-0 text-ui-sm", !active && "text-foreground-subtle")}
                      >
                        {detail(conversation)}
                      </span>
                    </button>
                  </li>
                );
              })}
              {list.data.items.length < list.data.total ? (
                <li>
                  <Button
                    type="button"
                    variant="ghost"
                    size="lg"
                    className="w-full text-foreground-subtle"
                    disabled={list.loading}
                    onClick={list.loadMore}
                  >
                    {text("list.more", { count: list.data.total - list.data.items.length })}
                  </Button>
                </li>
              ) : null}
            </ul>
          ) : (
            <Hint>{text(query.trim() ? "conversations.noMatch" : "conversations.empty.all")}</Hint>
          )
        ) : list.issue ? (
          <Hint>
            <InboxIssueText issue={list.issue} />
          </Hint>
        ) : (
          <Hint>{intl.formatMessage({ id: "common.loading" })}</Hint>
        )}
      </div>
    </div>
  );
}

function Hint({ children }: { children: ReactNode }) {
  return (
    <p className="px-2.5 py-3 text-center text-ui-sm text-foreground-subtle" role="status">
      {children}
    </p>
  );
}
