import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ExternalLinkIcon, FileIcon, FileTextIcon, XIcon } from "lucide-react";
import type { LibraryDocument, LibraryIssueCode, LibraryOriginalView } from "@mcode/shared";
import { TID_LIBRARY_ORIGINAL, TID_LIBRARY_ORIGINAL_CLOSE } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useConnectorsSummary } from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelIconButton, PanelNotice } from "@/panel-kit/index.js";
import { LibraryConnectionButton } from "./LibraryConnectionButton.js";
import { libraryIssueText, reportLibraryFailure } from "./libraryErrors.js";
import { formatLibraryDay } from "./libraryFormat.js";
import { LibraryOriginalBlocks } from "./LibraryOriginalBlocks.js";
import { useLibraryLinks } from "./useLibraryLinks.js";
import { useLibrarySourceLabel } from "./useLibraryProductName.js";
import { useLibraryServices } from "./useLibraryServices.js";

export interface LibraryOriginalTarget {
  documentId: string;
  /** null 表示从文档开头看。 */
  anchor: string | null;
}

/** 要到“连接”里重新登录、补授权，或处理停下的连接器。 */
const CONNECTION_ISSUES: ReadonlySet<LibraryIssueCode> = new Set([
  "source-signed-out",
  "source-disabled",
  "source-not-authorized",
]);

/** 等一会儿或处理好以后，再读一次就可能成功的原因。 */
const RETRYABLE: ReadonlySet<LibraryIssueCode> = new Set([
  "open-failed",
  "source-offline",
  "source-rate-limited",
  "source-forbidden",
  "busy",
  "interrupted",
  "internal",
]);

interface OriginalState {
  target: LibraryOriginalTarget;
  attempt: number;
  document: LibraryDocument | null;
  view: LibraryOriginalView | null;
  issue: LibraryIssueCode | null;
}

/**
 * 原文侧栏：宽屏与内容并排，中等宽度盖在右侧，窄屏占满。
 * 只在打开和点“重试”时读，不随广播重读：每次都要重新解析原文件，整理期间广播很频繁。
 */
export function LibraryOriginalPanel({
  target,
  onClose,
  onOpenDocument,
}: {
  target: LibraryOriginalTarget;
  onClose: () => void;
  /** 已经在这份文档的详情里时为 null。 */
  onOpenDocument: ((documentId: string) => void) | null;
}) {
  const { intl, locale } = useMcodeIntl();
  const { library } = useLibraryServices();
  const links = useLibraryLinks();
  const { available: canConnect, isUninstalled } = useConnectorsSummary();
  const sourceLabel = useLibrarySourceLabel();
  const [state, setState] = useState<OriginalState | null>(null);
  const [attempt, setAttempt] = useState(0);
  const panel = useRef<HTMLElement>(null);
  const opener = useRef<Element | null>(null);
  const text = (id: string) => intl.formatMessage({ id: `library.original.${id}` });

  useEffect(() => {
    if (!library) return;
    let current = true;
    const { documentId, anchor } = target;
    void Promise.allSettled([
      library.getDocument(documentId),
      library.readOriginal({ documentId, anchor }),
    ]).then(([detail, view]) => {
      if (!current) return;
      setState({
        target,
        attempt,
        document: detail.status === "fulfilled" ? (detail.value?.document ?? null) : null,
        view: view.status === "fulfilled" ? view.value : null,
        issue: view.status === "rejected" ? reportLibraryFailure("original", view.reason) : null,
      });
    });
    return () => {
      current = false;
    };
  }, [attempt, library, target]);

  // 焦点进到侧栏，关闭后回到打开它的出处按钮，键盘用户不会丢失位置。
  useEffect(() => {
    const focused = document.activeElement;
    if (!panel.current?.contains(focused)) opener.current = focused;
    panel.current?.focus({ preventScroll: true });
  }, [target]);
  useEffect(
    () => () => {
      if (opener.current instanceof HTMLElement) opener.current.focus({ preventScroll: true });
    },
    [],
  );

  const loaded = state?.target === target && state.attempt === attempt ? state : null;
  useLayoutEffect(() => {
    if (loaded?.view)
      panel.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "center" });
  }, [loaded]);

  const retry = () => {
    // 按钮随提示一起消失，焦点留在侧栏里。
    panel.current?.focus({ preventScroll: true });
    setAttempt((value) => value + 1);
  };

  const source = loaded?.document ?? null;
  const issue = loaded?.issue ?? "internal";
  const online = source?.remote != null;
  const needsConnection = CONNECTION_ISSUES.has(issue);
  const uninstalled =
    needsConnection && source?.remote != null && isUninstalled(source.remote.connector);
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label={text("title")}
      data-testid={TID_LIBRARY_ORIGINAL}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.stopPropagation();
        onClose();
      }}
      className="absolute inset-0 z-20 flex min-h-0 flex-col bg-background outline-none @3xl/library:left-auto @3xl/library:w-96 @3xl/library:border-l @3xl/library:border-border @3xl/library:shadow-md @5xl/library:static @5xl/library:shrink-0 @5xl/library:shadow-none @7xl/library:w-lg"
    >
      <header className="flex shrink-0 flex-col gap-2 border-b border-border px-4 py-3">
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">
            <h2 className="line-clamp-2 break-words text-ui-base font-semibold leading-7 text-foreground">
              {source?.title ?? text("title")}
            </h2>
            {loaded?.view?.section ? (
              <p className="break-words text-ui-sm text-foreground-subtle">{loaded.view.section}</p>
            ) : null}
            {source ? (
              <p className="text-ui-sm text-foreground-subtle">
                {source.remote ? `${sourceLabel(source.remote.connector)} · ` : null}
                {intl.formatMessage(
                  { id: source.remote ? "library.detail.updatedAt" : "library.detail.contentAsOf" },
                  { date: formatLibraryDay(source.sourceModifiedAt, locale) },
                )}
              </p>
            ) : null}
          </div>
          <PanelIconButton
            label={intl.formatMessage({ id: "common.close" })}
            icon={XIcon}
            data-testid={TID_LIBRARY_ORIGINAL_CLOSE}
            onClick={onClose}
          />
        </div>
        {source ? (
          <div className="flex flex-wrap gap-2">
            {source.sourceUrl ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => links.openUrl(source.sourceUrl!)}
              >
                <ExternalLinkIcon data-icon="inline-start" aria-hidden="true" />
                {links.urlLabel(source)}
              </Button>
            ) : null}
            {links.canOpenFile(source) ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => void links.openFile(source.sourcePath!)}
              >
                <FileIcon data-icon="inline-start" aria-hidden="true" />
                {text("openFile")}
              </Button>
            ) : null}
            {onOpenDocument ? (
              <Button type="button" variant="outline" onClick={() => onOpenDocument(source.id)}>
                <FileTextIcon data-icon="inline-start" aria-hidden="true" />
                {text("openDetail")}
              </Button>
            ) : null}
          </div>
        ) : null}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        {!loaded ? (
          <p className="text-ui-sm text-foreground-subtle" role="status">
            {text("loading")}
          </p>
        ) : loaded.view ? (
          <>
            {loaded.view.unread ? (
              <PanelNotice tone="neutral" className="mb-4">
                {loaded.view.unread.code === "content-truncated"
                  ? text("truncated")
                  : libraryIssueText(intl, loaded.view.unread.code, online)}
              </PanelNotice>
            ) : null}
            <LibraryOriginalBlocks view={loaded.view} />
          </>
        ) : (
          <PanelNotice
            tone="warning"
            role="alert"
            action={
              needsConnection && canConnect ? (
                <LibraryConnectionButton uninstalled={uninstalled} />
              ) : RETRYABLE.has(issue) ? (
                <Button type="button" variant="outline" onClick={retry}>
                  {intl.formatMessage({ id: "common.retry" })}
                </Button>
              ) : null
            }
          >
            {uninstalled ? text("uninstalled") : libraryIssueText(intl, issue, online)}
          </PanelNotice>
        )}
      </div>
    </aside>
  );
}
