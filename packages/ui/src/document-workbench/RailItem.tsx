import { EllipsisIcon, FileIcon, PlusIcon, StarIcon, StarOffIcon } from "lucide-react";
import type { LibraryDocument } from "@mcode/shared";
import { TID_ASSISTANT_RAIL_ITEM, testId } from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.js";
import { ConnectorMark } from "@/connectors/index.js";
import { ROW_FOCUS_CLASS } from "./cardFocus.js";
import { useWorkbenchText } from "./workbenchText.js";

/** 列表要用到的几样。任务里的文档没有登记进资料库时，也能排进来。 */
export interface RailDocument {
  id: string;
  title: string;
  url: string | null;
  connector: string | null;
  /** 类型、部门、日期。 */
  detail: string;
  /** 没有登记进资料库的没有收藏，也不能另外点名。 */
  library: LibraryDocument | null;
}

export function railDocumentOf(document: LibraryDocument): RailDocument {
  return {
    id: document.id,
    title: document.title,
    url: document.sourceUrl,
    connector: document.remote?.connector ?? null,
    detail: [document.docType, document.department, document.date?.text]
      .filter(Boolean)
      .join(" · "),
    library: document,
  };
}

export function RailItem({
  document,
  active,
  mentioned,
  readOnly,
  onOpen,
  onMention,
  onToggleStar,
}: {
  document: RailDocument;
  /** 网页正停在这一篇。 */
  active: boolean;
  mentioned: boolean;
  /** 所属的连接器不支持修改，例如插件带来的。 */
  readOnly: boolean;
  onOpen(url: string): void;
  onMention(document: LibraryDocument): void;
  onToggleStar(document: LibraryDocument): void;
}) {
  const { text, title } = useWorkbenchText();
  const { url, library, connector } = document;
  // 没有网址的只能参考；平台的文档不是本机文件，要分开说。
  const limit =
    url === null && connector === null
      ? text("rail.localFile")
      : url === null || readOnly
        ? text("rail.readOnly")
        : null;
  const body = (
    <>
      {connector ? (
        <ConnectorMark connectorId={connector} className="mt-0.5 size-4" />
      ) : (
        <FileIcon className="mt-0.5 size-4 shrink-0 text-foreground-subtle" aria-hidden="true" />
      )}
      <span className="flex min-w-0 flex-1 flex-col">
        {/* 星号放在标题外面：标题长了只截标题，星号不会单独落到下一行，也不会被截掉。 */}
        <span className="flex min-w-0 items-start gap-1 text-ui-base text-foreground">
          <span className="line-clamp-2 min-w-0 break-words">{document.title}</span>
          {library?.starred ? (
            <StarIcon
              className="mt-1 size-3 shrink-0 fill-current text-primary"
              role="img"
              aria-label={text("rail.starred")}
            />
          ) : null}
        </span>
        {document.detail || limit ? (
          <span className="truncate text-ui-sm text-foreground-subtle">
            {[limit, document.detail].filter(Boolean).join(" · ")}
          </span>
        ) : null}
      </span>
    </>
  );
  const rowClass = "flex min-w-0 flex-1 items-start gap-2 rounded-lg px-2 py-1.5 text-left";
  return (
    <li
      className={cn(
        "group flex items-start rounded-lg pr-0.5 hover:bg-hover",
        active && "bg-selected",
      )}
      data-testid={testId(TID_ASSISTANT_RAIL_ITEM, document.id)}
    >
      {url ? (
        <button
          type="button"
          aria-current={active ? "page" : undefined}
          className={cn(rowClass, ROW_FOCUS_CLASS)}
          onClick={() => onOpen(url)}
        >
          {body}
        </button>
      ) : (
        <span className={rowClass}>{body}</span>
      )}
      {library ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={text("rail.more", { title: title(document.title) })}
              // 平时只留标题，鼠标移上来或键盘走到时才出现；触屏没有悬停，一直显示。
              className={cn(
                "mt-1 shrink-0 text-foreground-subtle opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100",
                ROW_FOCUS_CLASS,
              )}
            >
              <EllipsisIcon className="size-4" aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            {mentioned || (active && !readOnly) ? null : (
              <DropdownMenuItem onSelect={() => onMention(library)}>
                <PlusIcon className="size-4" aria-hidden="true" />
                {text("rail.mention")}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem onSelect={() => onToggleStar(library)}>
              {library.starred ? (
                <StarOffIcon className="size-4" aria-hidden="true" />
              ) : (
                <StarIcon className="size-4" aria-hidden="true" />
              )}
              {text(library.starred ? "rail.unstar" : "rail.star")}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </li>
  );
}
