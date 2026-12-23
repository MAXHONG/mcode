import { Fragment } from "react";
import type { LibraryCoverage } from "@mcode/shared";
import { TID_LIBRARY_COVERAGE } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { LibraryNotice } from "./LibraryParts.js";

export type LibraryCoverageGroup = "notReady" | "missing" | "changed";

/** 没有算进答案的文档必须写出来，否则会被当成“没有”。每一项都能点到对应的文档。 */
export function LibraryCoverageNote({
  coverage,
  onShowDocuments,
}: {
  coverage: LibraryCoverage | null;
  onShowDocuments: (group: LibraryCoverageGroup) => void;
}) {
  const { intl } = useMcodeIntl();
  if (!coverage) return null;
  const lines = [
    {
      id: "library.coverage.excluded",
      parts: [
        { id: "library.coverage.notReady", count: coverage.notReady, group: "notReady" },
        { id: "library.coverage.missing", count: coverage.missing, group: "missing" },
      ],
    },
    {
      id: "library.coverage.outdated",
      parts: [{ id: "library.coverage.changed", count: coverage.changed, group: "changed" }],
    },
  ] as const;
  const visible = lines
    .map((line) => ({ ...line, parts: line.parts.filter((part) => part.count > 0) }))
    .filter((line) => line.parts.length > 0);
  if (visible.length === 0) return null;

  return (
    <LibraryNotice tone="warning" data-testid={TID_LIBRARY_COVERAGE}>
      {visible.map((line) => (
        <p key={line.id}>
          {intl.formatMessage({ id: line.id })}
          {line.parts.map((part, index) => (
            <Fragment key={part.id}>
              {index > 0 ? intl.formatMessage({ id: "common.listSeparator" }) : null}
              <Button
                type="button"
                variant="link"
                className="h-auto px-0 text-ui-sm text-inherit underline"
                onClick={() => onShowDocuments(part.group)}
              >
                {intl.formatMessage({ id: part.id }, { count: part.count })}
              </Button>
            </Fragment>
          ))}
        </p>
      ))}
    </LibraryNotice>
  );
}
