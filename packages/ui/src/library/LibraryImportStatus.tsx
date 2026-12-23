import { useState } from "react";
import { ChevronDownIcon, XIcon } from "lucide-react";
import { type LibraryImportItem } from "@mcode/shared";
import {
  TID_LIBRARY_IMPORT_CANCEL,
  TID_LIBRARY_IMPORT_CLOSE,
  TID_LIBRARY_IMPORT_FAILURES,
  TID_LIBRARY_IMPORT_STATUS,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Progress } from "@/components/ui/progress.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { libraryIssueText } from "./libraryErrors.js";
import type { LibraryImportState } from "./libraryImporter.js";
import { LibraryIconButton } from "./LibraryParts.js";

const OUTCOMES = ["added", "updated", "unchanged", "rejected"] as const;

/** 页头下方的导入进度和结果。结果留到用户关闭，失败的文件逐个列出原因。 */
export function LibraryImportStatus({
  state,
  onCancel,
  onDismiss,
}: {
  state: LibraryImportState | null;
  onCancel: () => void;
  onDismiss: () => void;
}) {
  if (!state || state.phase === "idle") return null;
  return (
    <section
      className="flex shrink-0 flex-col gap-2 border-b border-border bg-background-alt px-4 py-2 text-ui-sm @xl/library:px-6"
      data-testid={TID_LIBRARY_IMPORT_STATUS}
      data-phase={state.phase}
    >
      {state.phase === "running" ? (
        <RunningImport state={state} onCancel={onCancel} />
      ) : (
        <FinishedImport state={state} onDismiss={onDismiss} />
      )}
    </section>
  );
}

function RunningImport({ state, onCancel }: { state: LibraryImportState; onCancel: () => void }) {
  const { intl } = useMcodeIntl();
  const uploading = state.currentName !== null;
  const ratio =
    state.total > 0 ? ((state.finished + (state.progress ?? 0)) / state.total) * 100 : 0;
  return (
    <div className="flex items-center gap-3">
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="truncate text-foreground" role="status">
          {uploading
            ? intl.formatMessage(
                { id: "library.import.uploading" },
                {
                  index: state.finished + 1,
                  total: state.total,
                  name: state.currentName ?? "",
                },
              )
            : intl.formatMessage({ id: "library.import.registering" })}
        </span>
        {uploading ? <Progress value={ratio} aria-hidden="true" /> : null}
      </div>
      {uploading ? (
        <Button
          type="button"
          variant="outline"
          data-testid={TID_LIBRARY_IMPORT_CANCEL}
          onClick={onCancel}
        >
          {intl.formatMessage({ id: "common.cancel" })}
        </Button>
      ) : null}
    </div>
  );
}

function FinishedImport({
  state,
  onDismiss,
}: {
  state: LibraryImportState;
  onDismiss: () => void;
}) {
  const { intl } = useMcodeIntl();
  const failures = state.items.filter((item) => item.outcome === "rejected");
  const [expanded, setExpanded] = useState(true);
  const counts = OUTCOMES.map((outcome) => ({
    outcome,
    count: state.items.filter((item) => item.outcome === outcome).length,
  })).filter((entry) => entry.count > 0);
  const summary = [
    ...counts.map(({ outcome, count }) =>
      intl.formatMessage({ id: `library.import.${outcome}` }, { count }),
    ),
    ...(state.skipped > 0
      ? [intl.formatMessage({ id: "library.import.skipped" }, { count: state.skipped })]
      : []),
  ];

  return (
    <>
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1 break-words text-foreground" role="status">
          <span className="font-medium">
            {state.issue
              ? libraryIssueText(intl, state.issue)
              : intl.formatMessage({
                  id: state.skipped > 0 ? "library.import.cancelled" : "library.import.finished",
                })}
          </span>{" "}
          {summary.length > 0
            ? summary.join(" · ")
            : state.issue
              ? null
              : intl.formatMessage({ id: "library.import.nothing" })}
        </div>
        {failures.length > 0 ? (
          <Button
            type="button"
            variant="ghost"
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
          >
            {intl.formatMessage({ id: "library.import.failures" })}
            <ChevronDownIcon
              data-icon="inline-end"
              className={cn("transition-transform", expanded && "rotate-180")}
              aria-hidden="true"
            />
          </Button>
        ) : null}
        <LibraryIconButton
          label={intl.formatMessage({ id: "common.close" })}
          icon={XIcon}
          data-testid={TID_LIBRARY_IMPORT_CLOSE}
          onClick={onDismiss}
        />
      </div>
      {expanded && failures.length > 0 ? <FailureList failures={failures} /> : null}
    </>
  );
}

function FailureList({ failures }: { failures: readonly LibraryImportItem[] }) {
  const { intl } = useMcodeIntl();
  return (
    <ul
      className="flex max-h-48 flex-col gap-1.5 overflow-y-auto pb-1"
      data-testid={TID_LIBRARY_IMPORT_FAILURES}
    >
      {failures.map((item, index) => (
        <li key={`${index}:${item.fileName}`} className="flex flex-col">
          <span className="break-all font-medium text-foreground">{item.fileName}</span>
          <span className="text-foreground-subtle">
            {libraryIssueText(intl, item.issue?.code ?? "internal")}
          </span>
        </li>
      ))}
    </ul>
  );
}
