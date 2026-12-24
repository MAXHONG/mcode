import { useMemo, useState } from "react";
import { CopyIcon, TriangleAlertIcon } from "lucide-react";
import { DOCUMENT_ASSISTANT_BROADCAST_CHANNEL } from "@mcode/services";
import type { AssistantDocument, AssistantRows, AssistantSendInput } from "@mcode/shared";
import { TID_ASSISTANT_ROWS } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useServiceQuery } from "@/panel-kit/index.js";
import { useWorkbenchServices } from "./useWorkbenchServices.js";
import { reportWorkbenchFailure, type WorkbenchFailure } from "./workbenchErrors.js";
import { useWorkbenchText } from "./workbenchText.js";

const PAGE_SIZE = 50;

/** 单元格里的换行和制表符会打乱粘贴出来的格子。 */
const plainCell = (cell: string) => cell.replace(/[\t\r\n]+/gu, " ");

type AssistantSource = AssistantSendInput["documents"][number];

/** 登记过的按资料库的编号点名：账号是定好的，不用再认一次网址。 */
function sourceOf(documents: readonly AssistantDocument[], number: number): AssistantSource | null {
  const document = documents.find((item) => item.number === number);
  if (document?.libraryId) return { libraryId: document.libraryId };
  return document?.url ? { url: document.url } : null;
}

/** 筛选结果。行由程序在读到的全部行上算出，这里只显示。 */
export function RowsTable({
  rowsId,
  documents,
  canAsk,
  onShowInDocument,
}: {
  rowsId: string;
  documents: readonly AssistantDocument[];
  /** 正在发送或退回时不能再说话。 */
  canAsk: boolean;
  /** 等于替用户说一句话，会出计划。带上是从哪一篇筛的。 */
  onShowInDocument(source: AssistantSource | null): void;
}) {
  const { intl } = useMcodeIntl();
  const { text } = useWorkbenchText();
  const { assistant } = useWorkbenchServices();
  const load = useMemo(
    () => (assistant ? () => assistant.getRows({ rowsId }) : null),
    [assistant, rowsId],
  );
  const { data, loading, issue, refresh } = useServiceQuery<AssistantRows | null, WorkbenchFailure>(
    load,
    {
      // 结果不会变，不跟着广播重读。
      broadcast: null,
      channel: DOCUMENT_ASSISTANT_BROADCAST_CHANNEL,
      active: true,
      report: (error) => reportWorkbenchFailure("get-rows", error),
    },
  );
  if (data) {
    return (
      <LoadedRows
        rows={data}
        documents={documents}
        canAsk={canAsk}
        onShowInDocument={onShowInDocument}
      />
    );
  }
  return (
    <p className="rounded-lg bg-surface px-2.5 py-2 text-ui-sm text-foreground-subtle">
      {loading
        ? intl.formatMessage({ id: "common.loading" })
        : text(issue ? "rows.failed" : "rows.gone")}
      {issue ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="ml-2"
          onClick={() => void refresh()}
        >
          {intl.formatMessage({ id: "common.retry" })}
        </Button>
      ) : null}
    </p>
  );
}

function LoadedRows({
  rows,
  documents,
  canAsk,
  onShowInDocument,
}: {
  rows: AssistantRows;
  documents: readonly AssistantDocument[];
  canAsk: boolean;
  onShowInDocument(source: AssistantSource | null): void;
}) {
  const { text, count, counted, condition, documentTitle, list } = useWorkbenchText();
  const [limit, setLimit] = useState(PAGE_SIZE);
  const numbered = rows.rows.some(({ row }) => row !== null);
  const visible = rows.rows.slice(0, limit);
  const notes = [
    { id: "incomplete", places: rows.complete ? 0 : rows.scanned, warning: true },
    { id: "unrecognized", places: rows.unrecognized, warning: true },
    { id: "blank", places: rows.blank, warning: false },
    { id: "hidden", places: rows.hidden, warning: false },
    {
      id: "truncated",
      places: rows.matched > rows.rows.length ? rows.rows.length : 0,
      warning: false,
    },
  ].filter(({ places }) => places > 0);

  const copy = async () => {
    const lines = [
      [...(numbered ? [text("rows.row")] : []), ...rows.columns],
      ...rows.rows.map(({ row, cells }) => [
        ...(numbered ? [row === null ? "" : String(row)] : []),
        ...cells,
      ]),
    ];
    try {
      await navigator.clipboard.writeText(
        lines.map((line) => line.map(plainCell).join("\t")).join("\n"),
      );
      toast(counted("rows.copied", rows.rows.length), { variant: "success" });
    } catch {
      toast(text("rows.copyFailed"), { variant: "warning" });
    }
  };

  return (
    <section
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-card-border bg-card p-3"
      aria-label={counted("rows.title", rows.matched)}
      data-testid={TID_ASSISTANT_ROWS}
    >
      <div className="flex min-w-0 flex-col gap-0.5">
        <h3 className="text-ui-base font-medium text-foreground">
          {counted(rows.complete ? "rows.title" : "rows.titleIncomplete", rows.matched)}
        </h3>
        <p className="text-ui-sm break-words text-foreground-subtle">
          {[
            documentTitle(documents, rows.document),
            rows.grid,
            list(rows.conditions.map(condition)),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
      {notes.length > 0 ? (
        <ul className="flex flex-col gap-1 text-ui-sm">
          {notes.map(({ id, places, warning }) => (
            <li
              key={id}
              className={cn(
                "flex items-start gap-1.5",
                warning ? "text-warning-surface-foreground" : "text-foreground-subtle",
              )}
            >
              {warning ? (
                <TriangleAlertIcon className="mt-1 size-3 shrink-0" aria-hidden="true" />
              ) : null}
              <span className="min-w-0 break-words">{counted(`rows.${id}`, places)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {rows.rows.length > 0 ? (
        <div className="max-h-72 min-w-0 overflow-auto rounded-lg border border-border">
          <table className="w-max min-w-full border-separate border-spacing-0 text-left text-ui-sm">
            <thead>
              <tr>
                {numbered ? (
                  <th
                    scope="col"
                    className="sticky top-0 left-0 z-20 border-r border-b border-border bg-background px-2 py-1 font-medium whitespace-nowrap text-foreground-subtle"
                  >
                    {text("rows.row")}
                  </th>
                ) : null}
                {rows.columns.map((column, index) => (
                  <th
                    key={index}
                    scope="col"
                    className="sticky top-0 z-10 max-w-52 truncate border-b border-border bg-background px-2 py-1 font-medium text-foreground"
                    title={column}
                  >
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {visible.map(({ row, cells, hidden }, index) => (
                <tr key={index}>
                  {numbered ? (
                    <th
                      scope="row"
                      className="sticky left-0 border-r border-b border-border bg-background px-2 py-1 font-normal whitespace-nowrap text-foreground-subtle tabular-nums"
                    >
                      {row === null ? "" : count(row)}
                      {hidden ? <span className="ml-1">{text("rows.hiddenMark")}</span> : null}
                    </th>
                  ) : null}
                  {rows.columns.map((_, cell) => (
                    <td
                      key={cell}
                      className="max-w-52 truncate border-b border-border px-2 py-1 text-foreground"
                      title={cells[cell]}
                    >
                      {cells[cell]}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          {visible.length < rows.rows.length ? (
            <Button
              type="button"
              variant="ghost"
              className="sticky left-0 text-foreground-subtle"
              onClick={() => setLimit((value) => value + PAGE_SIZE)}
            >
              {text("rows.more", { count: count(rows.rows.length - visible.length) })}
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {rows.rows.length > 0 ? (
          <>
            <Button type="button" variant="outline" onClick={() => void copy()}>
              <CopyIcon data-icon="inline-start" aria-hidden="true" />
              {text("rows.copy")}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!canAsk}
              onClick={() => onShowInDocument(sourceOf(documents, rows.document))}
            >
              {text("rows.showInDocument")}
            </Button>
          </>
        ) : null}
      </div>
    </section>
  );
}
