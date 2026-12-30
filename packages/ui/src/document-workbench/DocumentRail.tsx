import { useCallback, useMemo } from "react";
import { ListFilterIcon } from "lucide-react";
import type { LibraryDocument } from "@mcode/shared";
import {
  TID_ASSISTANT_RAIL,
  TID_ASSISTANT_RAIL_GROUP,
  TID_ASSISTANT_RAIL_SEARCH,
  testId,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { useConnectorsSummary } from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { SettingsSearchInput } from "@/settings/SettingsSearchInput.js";
import { AddToLibrary } from "./AddToLibrary.js";
import { usePageDocument } from "./assistantPages.js";
import type { DocumentRailProps } from "./contract.js";
import { OrganizeNotice } from "./OrganizeNotice.js";
import { RailItem } from "./RailItem.js";
import { useAssistantThread } from "./useAssistantThread.js";
import { railGroupsOf, useRailDocuments } from "./useRailDocuments.js";
import { useWorkbenchServices } from "./useWorkbenchServices.js";
import { useWorkbenchErrorToast } from "./workbenchErrors.js";
import { useDraft, useMentions, useWorkbenchMemory, type RailGrouping } from "./workbenchMemory.js";
import { useWorkbenchText } from "./workbenchText.js";

export function DocumentRail(props: DocumentRailProps) {
  const { documents } = useWorkbenchServices();
  return documents ? <RailContent {...props} /> : null;
}

function RailContent({ pageUrl, onOpenDocument }: DocumentRailProps) {
  const { intl } = useMcodeIntl();
  const { text } = useWorkbenchText();
  const { documents: service, library } = useWorkbenchServices();
  const showError = useWorkbenchErrorToast();
  const [remembered] = useWorkbenchMemory("thread", undefined);
  const threadId = remembered ?? null;
  const [draft] = useDraft(threadId);
  const [mentions, setMentions] = useMentions(threadId);
  const [search, setSearch] = useWorkbenchMemory("search", "");
  const [grouping, setGrouping] = useWorkbenchMemory("grouping", "updated");
  const searching = search.trim() !== "";
  const { data, loading, issue, refresh } = useRailDocuments(searching ? search : draft);
  const thread = useAssistantThread(threadId).data;
  const used = thread?.tasks.at(-1)?.documents;
  const { products } = useConnectorsSummary();
  const page = usePageDocument(pageUrl);
  const current = page.ready?.document ?? null;
  const refreshPage = page.refresh;
  const recheckPage = useCallback(() => void refreshPage(), [refreshPage]);
  const groups = useMemo(
    () => (data ? railGroupsOf(data, used ?? [], { searching, grouping }) : []),
    [data, grouping, searching, used],
  );

  const toggleStar = async ({ id, starred }: LibraryDocument) => {
    try {
      await library?.updateDocument({ id, starred: !starred });
    } catch (error) {
      showError("star", error);
    }
    await refresh();
  };
  const setRecent = async (enabled: boolean) => {
    try {
      await service?.setRecent({ enabled });
    } catch (error) {
      showError("set-recent", error);
    }
    await refresh();
  };

  return (
    <nav
      aria-label={text("rail.title")}
      className="flex h-full min-h-0 w-full min-w-0 flex-col bg-background text-foreground"
      data-testid={TID_ASSISTANT_RAIL}
    >
      <div className="flex shrink-0 items-center gap-1 p-2">
        <SettingsSearchInput
          value={search}
          placeholder={text("rail.search")}
          aria-label={text("rail.search")}
          clearLabel={text("rail.clearSearch")}
          data-testid={TID_ASSISTANT_RAIL_SEARCH}
          containerClassName="min-w-0 flex-1"
          className="h-8 rounded-lg compact-web:text-mobile-input-safe"
          onChange={(event) => setSearch(event.target.value)}
          onClear={() => setSearch("")}
        />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-lg"
              className="text-foreground-subtle"
              aria-label={text("rail.arrange")}
              title={text("rail.arrange")}
            >
              <ListFilterIcon className="size-4" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-60">
            <DropdownMenuLabel>{text("rail.group.others")}</DropdownMenuLabel>
            <DropdownMenuRadioGroup
              value={grouping}
              onValueChange={(value) => setGrouping(value as RailGrouping)}
            >
              {(["updated", "type", "department"] as const).map((value) => (
                <DropdownMenuRadioItem key={value} value={value}>
                  {text(`rail.grouping.${value}`)}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuCheckboxItem
              checked={data?.recentEnabled ?? false}
              disabled={!data}
              onCheckedChange={(checked) => void setRecent(checked === true)}
            >
              <span className="flex min-w-0 flex-col">
                {text("rail.recent")}
                <span className="text-ui-sm text-foreground-subtle">{text("rail.recentHint")}</span>
              </span>
            </DropdownMenuCheckboxItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {searching ? null : <OrganizeNotice />}
      {!searching && current && current.libraryId === null ? (
        <AddToLibrary key={current.url} document={current} onRegistered={recheckPage} />
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3" aria-busy={loading}>
        {groups.map(({ key, kind, label, documents }) => (
          <section
            key={key}
            className="flex flex-col pb-2"
            data-testid={testId(TID_ASSISTANT_RAIL_GROUP, kind)}
          >
            <h3 className="px-2 pt-1 pb-0.5 text-ui-sm text-foreground-subtle">
              {kind === "value"
                ? label || text(`rail.missing.${grouping}`)
                : text(`rail.group.${kind}`)}
            </h3>
            <ul className="flex flex-col">
              {documents.map((document) => (
                <RailItem
                  key={document.id}
                  document={document}
                  active={
                    document.id === current?.libraryId ||
                    (document.url !== null && document.url === pageUrl)
                  }
                  mentioned={mentions.some(({ libraryId }) => libraryId === document.id)}
                  readOnly={products.some(
                    ({ id, editing }) => id === document.connector && !editing,
                  )}
                  onOpen={onOpenDocument}
                  onMention={({ id, title }) =>
                    setMentions([...mentions, { libraryId: id, title }])
                  }
                  onToggleStar={(item) => void toggleStar(item)}
                />
              ))}
            </ul>
          </section>
        ))}
        {issue && !data ? (
          <p className="px-2 py-3 text-ui-sm text-foreground-subtle" role="alert">
            {text("rail.failed")}
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="ml-2"
              onClick={() => void refresh()}
            >
              {intl.formatMessage({ id: "common.retry" })}
            </Button>
          </p>
        ) : groups.length === 0 ? (
          <p className="px-2 py-3 text-ui-sm text-foreground-subtle" role="status">
            {!data
              ? intl.formatMessage({ id: "common.loading" })
              : text(searching ? "rail.noMatch" : "rail.empty")}
          </p>
        ) : null}
      </div>
    </nav>
  );
}
