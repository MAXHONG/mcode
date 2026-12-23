import { LIBRARY_LIMITS, type LibraryFacet, type LibraryOverview } from "@mcode/shared";
import {
  TID_LIBRARY_FILTER_DEPARTMENT,
  TID_LIBRARY_FILTER_DOC_TYPE,
  TID_LIBRARY_FILTER_STATUS,
  TID_LIBRARY_SEARCH,
} from "@mcode/shared/test-ids";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { cn } from "@/components/lib/utils.js";
import { useConnectorsSummary } from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { SettingsSearchInput } from "@/settings/SettingsSearchInput.js";
import { LibrarySourceFilterSelect } from "./LibrarySourceFilterSelect.js";
import type { LibraryDocumentFilters, LibraryStatusFilter } from "./useLibraryDocuments.js";

/** Radix Select 不接受空字符串作为选项值。 */
const ANY = "__any__";
const STATUS_FILTERS: readonly LibraryStatusFilter[] = ["all", "attention", "queued", "starred"];
/** 只有在线文档才有的状态。 */
const ONLINE_STATUS_FILTERS: readonly LibraryStatusFilter[] = [
  "all",
  "attention",
  "queued",
  "listed",
  "no-access",
  "starred",
];

export function LibraryDocumentFilterBar({
  overview,
  filters,
  onChange,
}: {
  overview: LibraryOverview;
  filters: LibraryDocumentFilters;
  onChange: (filters: LibraryDocumentFilters) => void;
}) {
  const { intl } = useMcodeIntl();
  const { products } = useConnectorsSummary();
  const searchLabel = intl.formatMessage({ id: "library.documents.search" });
  const showSource = filters.source !== null || products.some((product) => product.accounts > 0);
  // 账号移除后，保留下来的在线文档仍可能只登记了标题或没有权限。
  const hasOnline = showSource || overview.counts.listed + overview.counts.noAccess > 0;
  return (
    <div className="flex shrink-0 flex-col gap-2 px-3 pt-3 pb-2">
      <SettingsSearchInput
        data-testid={TID_LIBRARY_SEARCH}
        className="h-8 rounded-lg compact-web:text-mobile-input-safe"
        value={filters.query}
        maxLength={LIBRARY_LIMITS.maxQueryChars}
        onChange={(event) => onChange({ ...filters, query: event.target.value })}
        onClear={() => onChange({ ...filters, query: "" })}
        clearLabel={intl.formatMessage({ id: "settings.search.clear" })}
        placeholder={searchLabel}
        aria-label={searchLabel}
      />
      <div className={cn("grid gap-1.5", showSource ? "grid-cols-2" : "grid-cols-3")}>
        <Select
          value={filters.status}
          onValueChange={(value) => onChange({ ...filters, status: value as LibraryStatusFilter })}
        >
          <SelectTrigger
            className="w-full min-w-0 rounded-lg"
            aria-label={intl.formatMessage({ id: "library.filter.status" })}
            data-testid={TID_LIBRARY_FILTER_STATUS}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            {(hasOnline ? ONLINE_STATUS_FILTERS : STATUS_FILTERS).map((status) => (
              <SelectItem key={status} value={status}>
                {intl.formatMessage({ id: `library.filter.status.${status}` })}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {showSource ? (
          <LibrarySourceFilterSelect
            products={products}
            value={filters.source}
            onChange={(source) => onChange({ ...filters, source })}
          />
        ) : null}
        <FacetSelect
          label={intl.formatMessage({ id: "library.filter.department" })}
          anyLabel={intl.formatMessage({ id: "library.filter.anyDepartment" })}
          testId={TID_LIBRARY_FILTER_DEPARTMENT}
          facets={overview.departments}
          value={filters.department}
          onChange={(department) => onChange({ ...filters, department })}
        />
        <FacetSelect
          label={intl.formatMessage({ id: "library.filter.docType" })}
          anyLabel={intl.formatMessage({ id: "library.filter.anyDocType" })}
          testId={TID_LIBRARY_FILTER_DOC_TYPE}
          facets={overview.docTypes}
          value={filters.docType}
          onChange={(docType) => onChange({ ...filters, docType })}
        />
      </div>
    </div>
  );
}

function FacetSelect({
  label,
  anyLabel,
  testId,
  facets,
  value,
  onChange,
}: {
  label: string;
  anyLabel: string;
  testId: string;
  facets: readonly LibraryFacet[];
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  // 筛选中的值可能随文档移除而从选项里消失，保留它才能看见并取消。
  const options =
    value === null || facets.some((facet) => facet.value === value)
      ? facets
      : [{ value, count: 0 }, ...facets];
  return (
    <Select
      value={value ?? ANY}
      onValueChange={(next) => onChange(next === ANY ? null : next)}
      disabled={options.length === 0}
    >
      <SelectTrigger className="w-full min-w-0 rounded-lg" aria-label={label} data-testid={testId}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent position="popper" align="start" className="max-w-72">
        <SelectItem value={ANY}>{anyLabel}</SelectItem>
        {options.map((facet) => (
          <SelectItem key={facet.value} value={facet.value}>
            {facet.value}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
