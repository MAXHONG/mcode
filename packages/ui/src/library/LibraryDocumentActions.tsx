import type { ReactNode } from "react";
import {
  BookOpenTextIcon,
  ExternalLinkIcon,
  FileIcon,
  RefreshCwIcon,
  StarIcon,
  Trash2Icon,
} from "lucide-react";
import type { LibraryDocument } from "@mcode/shared";
import {
  TID_LIBRARY_DETAIL_OPEN_URL,
  TID_LIBRARY_DETAIL_ORIGINAL,
  TID_LIBRARY_DETAIL_REMOVE,
  TID_LIBRARY_DETAIL_REREAD,
  TID_LIBRARY_DETAIL_STAR,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelIconButton } from "@/panel-kit/index.js";
import { canOrganizeLibraryDocument, isLibraryOriginalUnreadable } from "./libraryFormat.js";

export function LibraryDocumentActions({
  document,
  openUrlLabel,
  canOpenFile,
  readButton,
  onOpenOriginal,
  onOpenFile,
  onOpenUrl,
  onReread,
  onToggleStar,
  onRemove,
}: {
  document: LibraryDocument;
  openUrlLabel: string;
  canOpenFile: boolean;
  readButton: ReactNode;
  onOpenOriginal: () => void;
  onOpenFile: () => void;
  onOpenUrl: () => void;
  onReread: () => void;
  onToggleStar: () => void;
  onRemove: () => void;
}) {
  const { intl } = useMcodeIntl();
  const text = (id: string) => intl.formatMessage({ id: `library.${id}` });
  // 正在排队或整理的文档不需要再点一次。
  const pending = document.status === "queued" || document.status === "reading";
  // 只登记了标题的还没有整理过，由状态说明里的“整理这篇”开始。
  const canReread = document.status !== "listed" && canOrganizeLibraryDocument(document);

  return (
    <div className="flex flex-wrap items-center gap-2">
      {isLibraryOriginalUnreadable(document) ? null : (
        <Button
          type="button"
          variant="outline"
          size="lg"
          data-testid={TID_LIBRARY_DETAIL_ORIGINAL}
          onClick={onOpenOriginal}
        >
          <BookOpenTextIcon data-icon="inline-start" aria-hidden="true" />
          {text("original.view")}
        </Button>
      )}
      {document.sourceUrl ? (
        <Button
          type="button"
          variant="outline"
          size="lg"
          data-testid={TID_LIBRARY_DETAIL_OPEN_URL}
          onClick={onOpenUrl}
        >
          <ExternalLinkIcon data-icon="inline-start" aria-hidden="true" />
          {openUrlLabel}
        </Button>
      ) : null}
      {readButton}
      {canOpenFile ? (
        <Button type="button" variant="outline" size="lg" onClick={onOpenFile}>
          <FileIcon data-icon="inline-start" aria-hidden="true" />
          {text("original.openFile")}
        </Button>
      ) : null}
      <div className="ml-auto flex items-center gap-0.5">
        <PanelIconButton
          label={text(document.starred ? "detail.unstar" : "detail.star")}
          icon={StarIcon}
          iconClassName={cn(document.starred && "fill-current")}
          className={cn(document.starred && "text-primary hover:text-primary")}
          aria-pressed={document.starred}
          data-testid={TID_LIBRARY_DETAIL_STAR}
          onClick={onToggleStar}
        />
        {canReread ? (
          <PanelIconButton
            label={text("detail.reread")}
            icon={RefreshCwIcon}
            disabled={pending}
            data-testid={TID_LIBRARY_DETAIL_REREAD}
            onClick={onReread}
          />
        ) : null}
        <PanelIconButton
          label={text("detail.remove")}
          icon={Trash2Icon}
          className="hover:text-destructive"
          data-testid={TID_LIBRARY_DETAIL_REMOVE}
          onClick={onRemove}
        />
      </div>
    </div>
  );
}
