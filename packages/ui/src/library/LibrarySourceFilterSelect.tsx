import { TID_LIBRARY_FILTER_SOURCE } from "@mcode/shared/test-ids";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import type { ConnectorsSummary } from "@/connectors/contract.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import type { LibrarySourceFilter } from "./useLibraryDocuments.js";
import { useLibraryProductName } from "./useLibraryProductName.js";

const ANY = "any";

/** 产品和知识库的 id 可能相同，加前缀区分。 */
function valueOf(filter: LibrarySourceFilter): string {
  return filter.scope ? `scope:${filter.scope.id}` : `connector:${filter.connector}`;
}

/** 按来源筛选：先是产品，下面缩进列出它的知识库。 */
export function LibrarySourceFilterSelect({
  products,
  value,
  onChange,
}: {
  products: ConnectorsSummary["products"];
  value: LibrarySourceFilter | null;
  onChange: (value: LibrarySourceFilter | null) => void;
}) {
  const { intl } = useMcodeIntl();
  const productName = useLibraryProductName();
  const nameOf = (filter: LibrarySourceFilter) =>
    filter.scope?.name ?? productName(filter.connector);
  const anyLabel = intl.formatMessage({ id: "library.filter.anySource" });
  const options = new Map<string, LibrarySourceFilter>();
  const add = (filter: LibrarySourceFilter) => options.set(valueOf(filter), filter);
  for (const { id: connector, accounts, sources } of products) {
    if (accounts === 0) continue;
    add({ connector, scope: null });
    for (const { id, name } of sources) add({ connector, scope: { id, name } });
  }
  // 筛选中的来源可能刚停止同步或退出登录，保留它才能看见并取消。
  if (value && !options.has(valueOf(value))) add(value);

  return (
    <Select
      value={value ? valueOf(value) : ANY}
      onValueChange={(next) => onChange(options.get(next) ?? null)}
    >
      <SelectTrigger
        className="w-full min-w-0 rounded-lg"
        aria-label={intl.formatMessage({ id: "library.filter.source" })}
        data-testid={TID_LIBRARY_FILTER_SOURCE}
      >
        <SelectValue>
          <span className="truncate">{value ? nameOf(value) : anyLabel}</span>
        </SelectValue>
      </SelectTrigger>
      <SelectContent position="popper" align="start" className="max-w-72">
        <SelectItem value={ANY}>{anyLabel}</SelectItem>
        {[...options].map(([key, filter]) => (
          <SelectItem key={key} value={key} className={filter.scope ? "pl-5" : undefined}>
            {nameOf(filter)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
