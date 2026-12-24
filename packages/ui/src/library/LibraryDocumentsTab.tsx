import type { ReactNode } from "react";
import { MousePointerClickIcon } from "lucide-react";
import type { LibraryOverview } from "@mcode/shared";
import { TID_LIBRARY_DOCUMENTS } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelNotice } from "@/panel-kit/index.js";
import type { LibraryPageProps } from "./contract.js";
import { LibraryDocumentDetail } from "./LibraryDocumentDetail.js";
import { LibraryDocumentFilterBar } from "./LibraryDocumentFilterBar.js";
import { LibraryDocumentList } from "./LibraryDocumentList.js";
import { libraryIssueText } from "./libraryErrors.js";
import type { LibraryOriginalTarget } from "./LibraryOriginalPanel.js";
import { LibraryQueueBanner } from "./LibraryQueueBanner.js";
import {
  hasLibraryFilters,
  NO_LIBRARY_FILTERS,
  useLibraryDocuments,
  type LibraryDocumentFilters,
} from "./useLibraryDocuments.js";

/** 文档列表 + 详情。选中项决定窄屏显示哪一栏，返回即取消选中。 */
export function LibraryDocumentsTab({
  active,
  overview,
  filters,
  selectedId,
  guide,
  onFiltersChange,
  onSelect,
  onOpenModels,
  onOpenOriginal,
  renderRead,
  renderAiChanges,
}: {
  active: boolean;
  overview: LibraryOverview;
  filters: LibraryDocumentFilters;
  selectedId: string | null;
  /** 三步还没做完时，没选文档的右侧继续显示引导。 */
  guide: ReactNode;
  onFiltersChange: (filters: LibraryDocumentFilters) => void;
  onSelect: (id: string | null) => void;
  onOpenModels: () => void;
  onOpenOriginal: (target: LibraryOriginalTarget) => void;
  renderRead: LibraryPageProps["renderRead"];
  renderAiChanges: LibraryPageProps["renderAiChanges"];
}) {
  const { intl } = useMcodeIntl();
  const documents = useLibraryDocuments(filters, active);
  const text = (id: string) => intl.formatMessage({ id: `library.${id}` });
  const empty = overview.counts.total === 0;

  if (empty && !hasLibraryFilters(filters) && selectedId === null) return guide;

  return (
    <div className="flex min-h-0 min-w-0 flex-1" data-testid={TID_LIBRARY_DOCUMENTS}>
      <aside
        aria-label={text("tab.documents")}
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col @3xl/library:w-80 @3xl/library:flex-none @3xl/library:border-r @3xl/library:border-border",
          selectedId !== null && "@max-3xl/library:hidden",
        )}
      >
        <LibraryDocumentFilterBar
          overview={overview}
          filters={filters}
          onChange={onFiltersChange}
        />
        <LibraryQueueBanner overview={overview} onOpenModels={onOpenModels} />
        {/* 读取失败时不能留着旧列表：它会被当成这次搜索的结果。 */}
        {documents.issue ? (
          <PanelNotice
            tone="danger"
            className="mx-3"
            role="alert"
            action={
              <Button type="button" variant="outline" onClick={() => void documents.refresh()}>
                {intl.formatMessage({ id: "common.retry" })}
              </Button>
            }
          >
            {libraryIssueText(intl, documents.issue)}
          </PanelNotice>
        ) : documents.data ? (
          <>
            <p className="sr-only" role="status">
              {intl.formatMessage(
                { id: "library.documents.resultCount" },
                { count: documents.data.total },
              )}
            </p>
            <LibraryDocumentList
              result={documents.data}
              query={documents.query}
              sourceScopeId={filters.source?.scope?.id ?? null}
              loading={documents.loading}
              selectedId={selectedId}
              onSelect={onSelect}
              onLoadMore={documents.loadMore}
              onClearFilters={() => onFiltersChange(NO_LIBRARY_FILTERS)}
            />
          </>
        ) : (
          <p className="px-4 py-2 text-ui-sm text-foreground-subtle" role="status">
            {intl.formatMessage({ id: "common.loading" })}
          </p>
        )}
      </aside>
      {selectedId !== null ? (
        <LibraryDocumentDetail
          key={selectedId}
          documentId={selectedId}
          overview={overview}
          active={active}
          onBack={() => onSelect(null)}
          onOpenModels={onOpenModels}
          onOpenOriginal={onOpenOriginal}
          renderRead={renderRead}
          renderAiChanges={renderAiChanges}
        />
      ) : (
        <div className="hidden min-h-0 min-w-0 flex-1 flex-col @3xl/library:flex">
          {guide ?? (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
              <MousePointerClickIcon
                className="size-5 text-foreground-subtlest"
                aria-hidden="true"
              />
              <p className="text-ui-sm text-foreground-subtle">{text("documents.selectHint")}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
