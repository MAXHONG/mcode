import { PlusIcon, Trash2Icon } from "lucide-react";
import type { LibraryConversationSummary } from "@mcode/shared";
import {
  TID_LIBRARY_CONVERSATION,
  TID_LIBRARY_CONVERSATION_NEW,
  TID_LIBRARY_CONVERSATION_REMOVE,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Spinner } from "@/components/ui/spinner.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl, useRelativeTime } from "@/i18n/IntlProvider.js";
import { libraryIssueText } from "./libraryErrors.js";
import { LibraryIconButton, LibraryNotice } from "./LibraryParts.js";
import type { LibraryQuery } from "./useLibraryQuery.js";

export function LibraryConversationList({
  className,
  conversations,
  selectedId,
  onSelect,
  onCreate,
  onRemove,
}: {
  className?: string;
  conversations: LibraryQuery<LibraryConversationSummary[]>;
  selectedId: string | null;
  onSelect: (id: string) => void;
  onCreate: () => void;
  onRemove: (conversation: LibraryConversationSummary) => void;
}) {
  const { intl } = useMcodeIntl();
  const formatRelative = useRelativeTime();
  return (
    <aside
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col gap-2 @3xl/library:w-64 @3xl/library:flex-none @3xl/library:border-r @3xl/library:border-border",
        className,
      )}
      aria-label={intl.formatMessage({ id: "library.conversation.list" })}
    >
      <div className="shrink-0 px-3 pt-3">
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="w-full"
          data-testid={TID_LIBRARY_CONVERSATION_NEW}
          onClick={onCreate}
        >
          <PlusIcon data-icon="inline-start" aria-hidden="true" />
          {intl.formatMessage({ id: "library.conversation.new" })}
        </Button>
      </div>
      {conversations.data === null ? (
        conversations.issue ? (
          <div className="px-3">
            <LibraryNotice
              tone="danger"
              role="alert"
              action={
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void conversations.refresh()}
                >
                  {intl.formatMessage({ id: "common.retry" })}
                </Button>
              }
            >
              {libraryIssueText(intl, conversations.issue)}
            </LibraryNotice>
          </div>
        ) : (
          <p className="px-4 py-2 text-ui-sm text-foreground-subtle" role="status">
            {intl.formatMessage({ id: "common.loading" })}
          </p>
        )
      ) : conversations.data.length === 0 ? (
        <p className="px-4 py-2 text-ui-sm text-foreground-subtle">
          {intl.formatMessage({ id: "library.conversation.empty" })}
        </p>
      ) : (
        <ul className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto px-2 pb-2">
          {conversations.data.map((conversation) => (
            <li
              key={conversation.id}
              className={cn(
                "flex items-center rounded-lg pr-1 transition-colors",
                conversation.id === selectedId ? "bg-selected" : "hover:bg-hover",
              )}
            >
              <button
                type="button"
                aria-current={conversation.id === selectedId ? "true" : undefined}
                data-testid={TID_LIBRARY_CONVERSATION}
                data-conversation-id={conversation.id}
                className="flex min-w-0 flex-1 flex-col rounded-lg px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused"
                onClick={() => onSelect(conversation.id)}
              >
                <span className="w-full truncate text-ui-base text-foreground">
                  {conversation.title}
                </span>
                <span className="flex items-center gap-1 text-ui-sm text-foreground-subtlest">
                  {conversation.running ? (
                    <>
                      <Spinner className="size-3" aria-hidden="true" role={undefined} />
                      {intl.formatMessage({ id: "library.conversation.running" })}
                    </>
                  ) : (
                    formatRelative(conversation.updatedAt)
                  )}
                </span>
              </button>
              <LibraryIconButton
                label={intl.formatMessage(
                  { id: "library.conversation.remove" },
                  { title: conversation.title },
                )}
                icon={Trash2Icon}
                iconClassName="size-3.5"
                className="text-foreground-subtlest hover:text-destructive"
                data-testid={TID_LIBRARY_CONVERSATION_REMOVE}
                onClick={() => onRemove(conversation)}
              />
            </li>
          ))}
        </ul>
      )}
    </aside>
  );
}
