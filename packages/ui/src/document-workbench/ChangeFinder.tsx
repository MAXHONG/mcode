import { useMemo, useState } from "react";
import type { EditSpot } from "@mcode/shared";
import { TID_ASSISTANT_CHANGES_SEARCH } from "@mcode/shared/test-ids";
import { SettingsSearchInput } from "@/settings/SettingsSearchInput.js";
import { hasSeveralGrids, useWorkbenchText } from "./workbenchText.js";

/** 一次最多 2,000 处，分几次显示。 */
const PAGE_SIZE = 100;
/** 不到这么多处时一眼看得完，不用查找。 */
const SEARCHABLE = 10;

interface FindableChange {
  spot: EditSpot;
  before: string | null;
  after: string | null;
}

const plain = (value: string) => value.normalize("NFKC").toLowerCase();

/** 改动清单里按名字、位置或内容找，分批显示。 */
export function useChangeFinder<Change extends FindableChange>(changes: readonly Change[]) {
  const { spot } = useWorkbenchText();
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const severalGrids = useMemo(
    () => hasSeveralGrids(changes.map((change) => change.spot)),
    [changes],
  );
  const wanted = plain(query.trim());
  const found = useMemo(
    () =>
      wanted === ""
        ? changes
        : changes.filter(({ spot: place, before, after }) =>
            [spot(place, severalGrids), before, after].some(
              (value) => value !== null && plain(value).includes(wanted),
            ),
          ),
    [changes, severalGrids, spot, wanted],
  );
  const visible = useMemo(() => found.slice(0, limit), [found, limit]);
  return {
    query,
    /** 换了要找的，从头显示起。 */
    setQuery: (value: string) => {
      setQuery(value);
      setLimit(PAGE_SIZE);
    },
    searching: wanted !== "",
    canSearch: changes.length > SEARCHABLE || query !== "",
    severalGrids,
    found,
    visible,
    left: found.length - visible.length,
    showMore: () => setLimit((value) => value + PAGE_SIZE),
  };
}

export function ChangeSearch({
  query,
  found,
  searching,
  onChange,
}: {
  query: string;
  found: number;
  searching: boolean;
  onChange(value: string): void;
}) {
  const { text, count } = useWorkbenchText();
  return (
    <div className="flex min-w-0 items-center gap-2">
      <SettingsSearchInput
        value={query}
        containerClassName="min-w-0 flex-1"
        placeholder={text("changes.search")}
        aria-label={text("changes.search")}
        clearLabel={text("rail.clearSearch")}
        data-testid={TID_ASSISTANT_CHANGES_SEARCH}
        onChange={(event) => onChange(event.target.value)}
        onClear={() => onChange("")}
      />
      <span
        className="shrink-0 text-ui-sm text-foreground-subtle tabular-nums empty:-ml-2"
        role="status"
      >
        {searching ? text("changes.found", { count: count(found) }) : null}
      </span>
    </div>
  );
}
