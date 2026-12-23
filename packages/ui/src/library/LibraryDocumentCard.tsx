import { ExternalLinkIcon } from "lucide-react";
import {
  LIBRARY_LIMITS,
  parseLibraryDate,
  type LibraryCardField,
  type LibraryDocument,
  type LibraryDocumentPatch,
  type LibraryOverview,
} from "@mcode/shared";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelChip } from "@/panel-kit/index.js";
import {
  LibraryEditableField,
  LibraryReadOnlyField,
  type LibraryFieldInput,
} from "./LibraryEditableField.js";
import { isLibrarySourceUrl } from "./libraryFormat.js";

export type LibraryCardPatch = Omit<LibraryDocumentPatch, "id">;

const splitKeywords = (value: string) => [
  ...new Set(
    value
      .split(/[,，、;；]/u)
      .map((keyword) => keyword.trim())
      .filter(Boolean),
  ),
];

/** 文档卡片上除标题外的字段；每个字段单独保存，不影响其他字段。在线文档的链接由来源决定，不能改。 */
export function LibraryDocumentCard({
  document,
  overview,
  onSave,
  onOpenUrl,
}: {
  document: LibraryDocument;
  overview: LibraryOverview;
  onSave: (patch: LibraryCardPatch) => Promise<boolean>;
  onOpenUrl: (url: string) => void;
}) {
  const { intl } = useMcodeIntl();
  const text = (id: string) => intl.formatMessage({ id: `library.${id}` });
  const empty = <span className="text-foreground-subtlest">{text("field.empty")}</span>;
  const field = (name: LibraryCardField, input: LibraryFieldInput) => ({
    name,
    label: text(`field.${name}`),
    edited: document.editedFields.includes(name),
    input,
  });

  const link = document.sourceUrl ? (
    <button
      type="button"
      className="inline-flex max-w-full items-center gap-1 rounded-sm text-icon-blue outline-none hover:underline focus-visible:ring-2 focus-visible:ring-input-border-focused"
      title={document.sourceUrl}
      onClick={() => onOpenUrl(document.sourceUrl!)}
    >
      <span className="truncate">{document.sourceUrl}</span>
      <ExternalLinkIcon className="size-3.5 shrink-0" aria-hidden="true" />
    </button>
  ) : null;

  return (
    <div className="flex flex-col gap-1 text-ui-base">
      <LibraryEditableField
        {...field("summary", {
          value: document.summary,
          multiline: true,
          maxLength: LIBRARY_LIMITS.maxSummaryChars,
        })}
        onSave={(summary) => onSave({ summary })}
      >
        {document.summary ? (
          <p className="py-0.5 whitespace-pre-wrap leading-relaxed">{document.summary}</p>
        ) : (
          empty
        )}
      </LibraryEditableField>
      <LibraryEditableField
        {...field("date", {
          value: document.date?.text ?? "",
          placeholder: text("field.datePlaceholder"),
          hint: text("field.dateHint"),
          validate: (value) =>
            value && !parseLibraryDate(value) ? text("field.dateInvalid") : null,
        })}
        onSave={(date) => onSave({ date: date || null })}
      >
        {document.date?.text ?? empty}
      </LibraryEditableField>
      <LibraryEditableField
        {...field("department", {
          value: document.department ?? "",
          maxLength: LIBRARY_LIMITS.maxTitleChars,
          suggestions: overview.departments.map((facet) => facet.value),
        })}
        onSave={(department) => onSave({ department: department || null })}
      >
        {document.department ?? empty}
      </LibraryEditableField>
      <LibraryEditableField
        {...field("docType", {
          value: document.docType ?? "",
          placeholder: text("field.docTypePlaceholder"),
          maxLength: LIBRARY_LIMITS.maxTitleChars,
          suggestions: overview.docTypes.map((facet) => facet.value),
        })}
        onSave={(docType) => onSave({ docType: docType || null })}
      >
        {document.docType ?? empty}
      </LibraryEditableField>
      <LibraryEditableField
        {...field("keywords", {
          value: document.keywords.join("，"),
          hint: intl.formatMessage(
            { id: "library.field.keywordsHint" },
            { count: LIBRARY_LIMITS.maxKeywords },
          ),
          validate: (value) =>
            splitKeywords(value).length > LIBRARY_LIMITS.maxKeywords
              ? text("field.keywordsTooMany")
              : null,
        })}
        onSave={(value) => onSave({ keywords: splitKeywords(value) })}
      >
        {document.keywords.length > 0 ? (
          <span className="flex min-h-7 flex-wrap items-center gap-1">
            {document.keywords.map((keyword) => (
              <PanelChip key={keyword}>{keyword}</PanelChip>
            ))}
          </span>
        ) : (
          empty
        )}
      </LibraryEditableField>
      {document.remote ? (
        link ? (
          <LibraryReadOnlyField name="sourceUrl" label={text("field.sourceUrl")}>
            {link}
          </LibraryReadOnlyField>
        ) : null
      ) : (
        <LibraryEditableField
          {...field("sourceUrl", {
            value: document.sourceUrl ?? "",
            placeholder: "https://",
            hint: text("field.sourceUrlHint"),
            validate: (value) =>
              value && !isLibrarySourceUrl(value) ? text("field.sourceUrlInvalid") : null,
          })}
          onSave={(sourceUrl) => onSave({ sourceUrl: sourceUrl || null })}
        >
          {link ?? empty}
        </LibraryEditableField>
      )}
    </div>
  );
}
