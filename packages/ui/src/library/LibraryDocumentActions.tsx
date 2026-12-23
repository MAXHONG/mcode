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
  TID_LIBRARY_DETAIL_ORIGINAL,
  TID_LIBRARY_DETAIL_REMOVE,
  TID_LIBRARY_DETAIL_REREAD,
  TID_LIBRARY_DETAIL_STAR,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { LibraryIconButton } from "./LibraryParts.js";

export function LibraryDocumentActions({
  document,
  canOpenFile,
  onOpenOriginal,
  onOpenFile,
  onOpenUrl,
  onReread,
  onToggleStar,
  onRemove,
}: {
  document: LibraryDocument;
  canOpenFile: boolean;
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

  return (
    <div className="flex flex-wrap items-center gap-2">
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
      {document.sourceUrl ? (
        <Button type="button" variant="outline" size="lg" onClick={onOpenUrl}>
          <ExternalLinkIcon data-icon="inline-start" aria-hidden="true" />
          {text("original.openUrl")}
        </Button>
      ) : null}
      {canOpenFile ? (
        <Button type="button" variant="outline" size="lg" onClick={onOpenFile}>
          <FileIcon data-icon="inline-start" aria-hidden="true" />
          {text("original.openFile")}
        </Button>
      ) : null}
      <div className="ml-auto flex items-center gap-0.5">
        <LibraryIconButton
          label={text(document.starred ? "detail.unstar" : "detail.star")}
          icon={StarIcon}
          iconClassName={cn(document.starred && "fill-current")}
          className={cn(document.starred && "text-primary hover:text-primary")}
          aria-pressed={document.starred}
          data-testid={TID_LIBRARY_DETAIL_STAR}
          onClick={onToggleStar}
        />
        <LibraryIconButton
          label={text("detail.reread")}
          icon={RefreshCwIcon}
          disabled={pending}
          data-testid={TID_LIBRARY_DETAIL_REREAD}
          onClick={onReread}
        />
        <LibraryIconButton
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
