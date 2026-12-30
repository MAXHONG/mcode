import { useMemo, type ReactNode } from "react";
import { ArrowLeftIcon, FileXIcon } from "lucide-react";
import { LIBRARY_BROADCAST_CHANNEL } from "@mcode/services";
import {
  LIBRARY_LIMITS,
  type LibraryDocumentDetail as DocumentDetail,
  type LibraryOverview,
} from "@mcode/shared";
import { TID_LIBRARY_DETAIL, TID_LIBRARY_DETAIL_BACK } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { spaceLatin } from "@/connectors/index.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelEmpty, PanelIconButton } from "@/panel-kit/index.js";
import type { LibraryPageProps } from "./contract.js";
import { LibraryDocumentActions } from "./LibraryDocumentActions.js";
import { LibraryDocumentCard } from "./LibraryDocumentCard.js";
import { LibraryDocumentNotice } from "./LibraryDocumentNotice.js";
import { LibraryDocumentOrigin } from "./LibraryDocumentOrigin.js";
import { LibraryEditableField } from "./LibraryEditableField.js";
import { libraryIssueText, useLibraryErrorToast } from "./libraryErrors.js";
import { isLibraryOriginalUnreadable } from "./libraryFormat.js";
import type { LibraryOriginalTarget } from "./LibraryOriginalPanel.js";
import { LibraryPointList } from "./LibraryPointList.js";
import { useLibraryLinks } from "./useLibraryLinks.js";
import { useLibraryProductName } from "./useLibraryProductName.js";
import { useLibraryQuery } from "./useLibraryQuery.js";
import { useLibraryServices } from "./useLibraryServices.js";

/** 父组件以 documentId 作为 key 渲染，换文档时编辑中的草稿自然丢弃。 */
export function LibraryDocumentDetail({
  documentId,
  overview,
  active,
  className,
  onBack,
  onOpenModels,
  onOpenOriginal,
  renderRead,
  renderAiChanges,
}: {
  documentId: string;
  overview: LibraryOverview;
  active: boolean;
  className?: string;
  onBack: () => void;
  onOpenModels: () => void;
  onOpenOriginal: (target: LibraryOriginalTarget) => void;
  renderRead: LibraryPageProps["renderRead"];
  renderAiChanges: LibraryPageProps["renderAiChanges"];
}) {
  const { intl } = useMcodeIntl();
  const productName = useLibraryProductName();
  const { library } = useLibraryServices();
  const links = useLibraryLinks();
  const showError = useLibraryErrorToast();
  const requestConfirmation = useConfirmDialog();
  const load = useMemo(
    () => (library ? () => library.getDocument(documentId) : null),
    [documentId, library],
  );
  const { data, loading, issue, accept, refresh } = useLibraryQuery(load, {
    channel: LIBRARY_BROADCAST_CHANNEL,
    active,
  });
  const text = (id: string) => intl.formatMessage({ id: `library.${id}` });

  /** 写入成功后采用服务返回的最新内容；失败时提示并返回 false，编辑框据此保留输入。 */
  const run = async (action: string, write: () => Promise<DocumentDetail | void>) => {
    try {
      const detail = await write();
      if (detail) accept(detail);
      return true;
    } catch (error) {
      showError(action, error);
      void refresh();
      return false;
    }
  };

  const shell = (children: ReactNode) => (
    <section
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col", className)}
      data-testid={TID_LIBRARY_DETAIL}
      data-document-id={documentId}
    >
      {children}
    </section>
  );
  const backButton = (
    <PanelIconButton
      label={text("detail.back")}
      icon={ArrowLeftIcon}
      className="-ml-1.5 @3xl/library:hidden"
      data-testid={TID_LIBRARY_DETAIL_BACK}
      onClick={onBack}
    />
  );

  if (!library || !data) {
    return shell(
      loading ? (
        <p className="p-6 text-ui-sm text-foreground-subtle" role="status">
          {intl.formatMessage({ id: "common.loading" })}
        </p>
      ) : (
        <PanelEmpty
          icon={FileXIcon}
          title={issue ? libraryIssueText(intl, issue) : text("detail.removed")}
        >
          <Button type="button" variant="outline" size="lg" className="mt-1" onClick={onBack}>
            {text("detail.back")}
          </Button>
        </PanelEmpty>
      ),
    );
  }

  const { document, points } = data;
  const product = document.remote ? productName(document.remote.connector) : null;
  const remove = async () => {
    const confirmed = await requestConfirmation({
      title: intl.formatMessage({ id: "library.detail.removeTitle" }, { title: document.title }),
      description: product
        ? spaceLatin(
            intl.formatMessage({ id: "library.detail.removeOnlineDescription" }, { product }),
          )
        : text(
            document.sourceKind === "upload"
              ? "detail.removeUploadDescription"
              : "detail.removeLocalDescription",
          ),
      confirmLabel: text("detail.remove"),
      cancelLabel: intl.formatMessage({ id: "common.cancel" }),
      confirmVariant: "destructive",
    });
    if (confirmed && (await run("remove", () => library.removeDocuments([documentId])))) onBack();
  };

  return shell(
    <>
      <header className="shrink-0 border-b border-border">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-3 px-4 py-4 @xl/library:px-6">
          <div className="flex min-w-0 items-start gap-2">
            {backButton}
            <div className="min-w-0 flex-1">
              <LibraryEditableField
                name="title"
                label={text("field.title")}
                hideLabel
                edited={document.editedFields.includes("title")}
                input={{
                  value: document.title,
                  maxLength: LIBRARY_LIMITS.maxTitleChars,
                  validate: (value) => (value ? null : text("field.titleRequired")),
                }}
                onSave={(title) =>
                  run("update", () => library.updateDocument({ id: documentId, title }))
                }
              >
                <h2 className="text-ui-lg font-semibold leading-7 text-foreground">
                  {document.title}
                </h2>
              </LibraryEditableField>
              <LibraryDocumentOrigin document={document} />
            </div>
          </div>
          <LibraryDocumentActions
            document={document}
            openUrlLabel={links.urlLabel(document)}
            canOpenFile={links.canOpenFile(document)}
            readButton={renderRead?.(document)}
            onOpenOriginal={() => onOpenOriginal({ documentId, anchor: null })}
            onOpenFile={() => void links.openFile(document.sourcePath!)}
            onOpenUrl={() => links.openUrl(document.sourceUrl!)}
            onReread={() => void run("reread", () => library.rereadDocuments([documentId]))}
            onToggleStar={() =>
              void run("star", () =>
                library.updateDocument({ id: documentId, starred: !document.starred }),
              )
            }
            onRemove={() => void remove()}
          />
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-5 @xl/library:px-6">
          <LibraryDocumentNotice
            document={document}
            paused={overview.queue.state === "paused"}
            onOpenModels={onOpenModels}
            onReread={() => void run("reread", () => library.rereadDocuments([documentId]))}
          />
          <LibraryDocumentCard
            document={document}
            overview={overview}
            onOpenUrl={links.openUrl}
            onSave={(patch) =>
              run("update", () => library.updateDocument({ id: documentId, ...patch }))
            }
          />
          <LibraryPointList
            documentId={documentId}
            points={points}
            onEdit={(edit) => run("point", () => library.editPoint(edit))}
            onOpenOriginal={
              isLibraryOriginalUnreadable(document)
                ? null
                : (anchor) => onOpenOriginal({ documentId, anchor })
            }
          />
          {renderAiChanges?.(documentId)}
        </div>
      </div>
    </>,
  );
}
