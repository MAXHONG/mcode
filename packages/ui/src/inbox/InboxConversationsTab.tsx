import { useState } from "react";
import { MessagesSquareIcon, SearchXIcon, TriangleAlertIcon } from "lucide-react";
import { INBOX_LIMITS, type InboxConversation, type InboxConversationMode } from "@mcode/shared";
import {
  TID_INBOX_CONVERSATION,
  TID_INBOX_CONVERSATION_FILTER,
  TID_INBOX_CONVERSATION_MODE,
  TID_INBOX_CONVERSATION_SEARCH,
  testId,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelEmpty } from "@/panel-kit/index.js";
import { SettingsSearchInput } from "@/settings/SettingsSearchInput.js";
import { InboxAccountSelect } from "./InboxAccountSelect.js";
import { useInboxErrorToast } from "./inboxErrors.js";
import { useInboxFormats } from "./inboxFormat.js";
import { InboxIssueText } from "./InboxIssueText.js";
import { useInboxMemory } from "./inboxMemory.js";
import { useInboxPage } from "./inboxContext.js";
import { InboxSectionPage } from "./InboxSectionPage.js";
import { useConversationTitle, useInboxText } from "./inboxText.js";
import {
  DEFAULT_CONVERSATION_FILTERS,
  useConversations,
  type ConversationFilter,
} from "./useConversations.js";

const FILTERS: readonly ConversationFilter[] = ["all", "followed", "muted", "unreadable"];
const MODES: readonly InboxConversationMode[] = ["auto", "followed", "muted"];

/** 选哪些群要关注、哪些会话不处理，也在这里列出读不到内容的。 */
export function InboxConversationsTab() {
  const { intl } = useMcodeIntl();
  const text = useInboxText();
  const { service, overview } = useInboxPage();
  const [filters, setFilters] = useInboxMemory("conversations", DEFAULT_CONVERSATION_FILTERS);
  const list = useConversations(service, filters);
  const searchLabel = text("conversations.search");

  return (
    <InboxSectionPage description={text("conversations.description")}>
      <div className="flex flex-wrap items-center gap-2">
        <SettingsSearchInput
          containerClassName="min-w-48 flex-1"
          className="h-8 rounded-lg compact-web:text-mobile-input-safe"
          data-testid={TID_INBOX_CONVERSATION_SEARCH}
          value={filters.query}
          maxLength={INBOX_LIMITS.maxQueryChars}
          onChange={(event) => setFilters({ ...filters, query: event.target.value })}
          onClear={() => setFilters({ ...filters, query: "" })}
          clearLabel={intl.formatMessage({ id: "settings.search.clear" })}
          placeholder={searchLabel}
          aria-label={searchLabel}
        />
        {overview.accounts.length > 1 ? (
          <InboxAccountSelect
            allowAny
            className="w-40 min-w-0"
            value={filters.accountId}
            onChange={(accountId) => setFilters({ ...filters, accountId })}
          />
        ) : null}
        <div className="flex flex-wrap gap-1" role="group" aria-label={text("conversations.show")}>
          {FILTERS.map((value) => (
            <Button
              key={value}
              type="button"
              variant="ghost"
              size="lg"
              aria-pressed={filters.show === value}
              data-testid={testId(TID_INBOX_CONVERSATION_FILTER, value)}
              className={cn(
                filters.show === value
                  ? "bg-selected text-foreground hover:bg-selected"
                  : "text-foreground-subtle",
              )}
              onClick={() => setFilters({ ...filters, show: value })}
            >
              {text(`conversations.show.${value}`)}
            </Button>
          ))}
        </div>
      </div>
      {list.data && list.data.items.length > 0 ? (
        <>
          <ul className="flex flex-col divide-y divide-border rounded-xl border border-border bg-card">
            {list.data.items.map((conversation) => (
              <li key={conversation.id}>
                <ConversationRow conversation={conversation} onChanged={list.refresh} />
              </li>
            ))}
          </ul>
          {list.data.items.length < list.data.total ? (
            <Button
              type="button"
              variant="ghost"
              size="lg"
              className="self-center text-foreground-subtle"
              disabled={list.loading}
              onClick={list.loadMore}
            >
              {text("list.more", { count: list.data.total - list.data.items.length })}
            </Button>
          ) : null}
        </>
      ) : list.data ? (
        <PanelEmpty
          icon={filters.query.trim() ? SearchXIcon : MessagesSquareIcon}
          title={text(
            filters.query.trim() ? "conversations.noMatch" : `conversations.empty.${filters.show}`,
          )}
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
        <p className="py-10 text-center text-ui-sm text-foreground-subtle" role="status">
          {intl.formatMessage({ id: "common.loading" })}
        </p>
      )}
    </InboxSectionPage>
  );
}

function ConversationRow({
  conversation,
  onChanged,
}: {
  conversation: InboxConversation;
  onChanged: () => Promise<void>;
}) {
  const text = useInboxText();
  const titleOf = useConversationTitle();
  const formats = useInboxFormats();
  const { service, productName, overview } = useInboxPage();
  const showError = useInboxErrorToast();
  const [busy, setBusy] = useState(false);
  const facts = [
    overview.accounts.length > 1 ? productName(conversation.connectorId) : null,
    text(`conversation.kind.${conversation.kind}`),
    conversation.lastMessageAt === null
      ? null
      : text("conversations.lastMessage", { time: formats.moment(conversation.lastMessageAt) }),
  ].filter((fact) => fact !== null);

  const setMode = async (mode: InboxConversationMode) => {
    setBusy(true);
    try {
      await service.editConversation({ conversationId: conversation.id, mode });
      await onChanged();
    } catch (error) {
      showError("conversation-edit", error);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5"
      data-testid={testId(TID_INBOX_CONVERSATION, conversation.id)}
    >
      <div className="min-w-40 flex-1">
        <p className="text-ui-base font-medium [overflow-wrap:anywhere] text-foreground">
          {titleOf(conversation)}
        </p>
        <p className="text-ui-sm text-foreground-subtle">{facts.join(" · ")}</p>
        {conversation.unreadable ? (
          <p className="text-ui-sm text-warning-surface-foreground">
            {text(`conversations.unreadable.${conversation.unreadable}`, {
              product: productName(conversation.connectorId),
            })}
          </p>
        ) : null}
      </div>
      <Select
        value={conversation.mode}
        disabled={busy}
        onValueChange={(value) => void setMode(value as InboxConversationMode)}
      >
        <SelectTrigger
          size="lg"
          className="w-36 min-w-0 shrink-0"
          aria-label={text("conversations.modeOf", { name: titleOf(conversation) })}
          data-testid={TID_INBOX_CONVERSATION_MODE}
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper" align="end">
          {MODES.map((mode) => (
            <SelectItem key={mode} value={mode}>
              {text(`conversations.mode.${mode}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
