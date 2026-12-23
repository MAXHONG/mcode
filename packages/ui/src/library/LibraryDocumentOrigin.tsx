import type { LibraryDocument } from "@mcode/shared";
import { TID_LIBRARY_DETAIL_SOURCE } from "@mcode/shared/test-ids";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { formatAttachmentSize } from "@/lib/chatAttachmentMetadata.js";
import { formatLibraryDay, formatLibraryMinute, libraryLocationLabel } from "./libraryFormat.js";
import { useLibraryProductName } from "./useLibraryProductName.js";

/** 标题下面的来历：文件写文件名和大小；在线文档写产品、所在的知识库、更新和确认时间。 */
export function LibraryDocumentOrigin({ document }: { document: LibraryDocument }) {
  const { intl, locale } = useMcodeIntl();
  const productName = useLibraryProductName();
  const { remote } = document;
  const text = (id: string, date: string) =>
    intl.formatMessage({ id: `library.detail.${id}` }, { date });
  const rowClass = "flex min-w-0 flex-wrap gap-x-2";
  // 在线文档的“文件名”是平台上的标题，用户改过标题时才需要另外写出来。
  const fileName =
    remote && document.fileName === document.title ? null : (
      <span className="max-w-full break-all">{document.fileName}</span>
    );
  const size =
    document.sizeBytes > 0 ? (
      <span className="shrink-0">{formatAttachmentSize(document.sizeBytes)}</span>
    ) : null;

  if (!remote)
    return (
      <div className={`${rowClass} text-ui-sm text-foreground-subtle`}>
        {fileName}
        {size}
        {/* 手动导出的文档不会自动更新，日期告诉用户内容新到哪一天。 */}
        <span className="shrink-0">
          {text("contentAsOf", formatLibraryDay(document.sourceModifiedAt, locale))}
        </span>
      </div>
    );

  return (
    <div
      className="flex min-w-0 flex-col gap-0.5 text-ui-sm text-foreground-subtle"
      data-testid={TID_LIBRARY_DETAIL_SOURCE}
    >
      <div className="flex min-w-0 gap-2">
        <span className="shrink-0 font-medium">{productName(remote.connector)}</span>
        {remote.locations.length > 0 ? (
          <ul className="flex min-w-0 flex-col gap-0.5">
            {remote.locations.map((location) => (
              <li key={location.scopeId} className="break-words">
                {libraryLocationLabel(location)}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {fileName || size ? (
        <div className={rowClass}>
          {fileName}
          {size}
        </div>
      ) : null}
      <div className={rowClass}>
        <span>{text("updatedAt", formatLibraryMinute(document.sourceModifiedAt, locale))}</span>
        <span>{text("seenAt", formatLibraryMinute(remote.seenAt, locale))}</span>
      </div>
    </div>
  );
}
