import { useCallback, useEffect, useRef, useState } from "react";
import { BookmarkPlusIcon, CheckIcon, CopyIcon, RotateCcwIcon, SquareIcon } from "lucide-react";
import type { LibraryCitation, LibraryTurn } from "@mcode/shared";
import {
  TID_LIBRARY_ANSWER,
  TID_LIBRARY_ANSWER_COPY,
  TID_LIBRARY_ANSWER_RETRY,
  TID_LIBRARY_ANSWER_SAVE_RULE,
  TID_LIBRARY_ANSWER_STOP,
  TID_LIBRARY_TURN,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Spinner } from "@/components/ui/spinner.js";
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { buildAnswerCopyText } from "./libraryAnswerText.js";
import { LibraryAnswerMarkdown } from "./LibraryAnswerMarkdown.js";
import { LibraryCitationList } from "./LibraryCitationList.js";
import { LibraryCoverageNote, type LibraryCoverageGroup } from "./LibraryCoverageNote.js";
import { libraryIssueText } from "./libraryErrors.js";

const COPIED_FEEDBACK_MS = 1_800;

export interface LibraryTurnActions {
  onOpenCitation: (citation: LibraryCitation) => void;
  onShowDocuments: (group: LibraryCoverageGroup) => void;
  onSaveRule: (turn: LibraryTurn) => void;
  onOpenModels: () => void;
  onStop: (turnId: string) => void;
  onAskAgain: (question: string) => void;
}

/** 一次问答：问题、进行中的阶段，或答案、出处和没算进去的文档。 */
export function LibraryTurnView({
  turn,
  canAsk,
  actions,
}: {
  turn: LibraryTurn;
  /** 正在回答时不能再问，重新提问按钮随之禁用。 */
  canAsk: boolean;
  actions: LibraryTurnActions;
}) {
  const { intl } = useMcodeIntl();
  const text = (id: string) => intl.formatMessage({ id: `library.${id}` });
  const askAgain = (
    <Button
      type="button"
      variant="ghost"
      className="text-foreground-subtle"
      disabled={!canAsk}
      data-testid={TID_LIBRARY_ANSWER_RETRY}
      onClick={() => actions.onAskAgain(turn.question)}
    >
      <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
      {text("answer.askAgain")}
    </Button>
  );

  return (
    <article
      className="flex flex-col gap-4"
      data-testid={TID_LIBRARY_TURN}
      data-status={turn.status}
    >
      <h3 className="ml-auto max-w-[85%] rounded-xl bg-secondary px-3 py-2 text-ui-base font-normal whitespace-pre-wrap break-words text-foreground">
        {turn.question}
      </h3>
      {turn.status === "running" ? (
        <TurnProgress turn={turn} onStop={() => actions.onStop(turn.id)} />
      ) : null}
      {turn.status === "done" ? (
        <div className="flex flex-col gap-4" data-testid={TID_LIBRARY_ANSWER}>
          <LibraryAnswerMarkdown
            text={turn.answer}
            citations={turn.citations}
            onOpenCitation={actions.onOpenCitation}
          />
          {turn.issue ? (
            <PanelNotice tone="warning">
              {/* 同一个错误码在文档上表示“只整理了一部分”，下一步不同。 */}
              {turn.issue.code === "content-truncated"
                ? text("answer.truncated")
                : libraryIssueText(intl, turn.issue.code)}
            </PanelNotice>
          ) : null}
          <LibraryCoverageNote coverage={turn.coverage} onShowDocuments={actions.onShowDocuments} />
          <LibraryCitationList
            citations={turn.citations}
            offlineConnectors={turn.coverage?.offlineConnectors ?? []}
            onOpen={actions.onOpenCitation}
          />
          <div className="-ml-2 flex flex-wrap items-center gap-1">
            <CopyAnswerButton turn={turn} />
            {askAgain}
            <Button
              type="button"
              variant="ghost"
              className="text-foreground-subtle"
              data-testid={TID_LIBRARY_ANSWER_SAVE_RULE}
              onClick={() => actions.onSaveRule(turn)}
            >
              <BookmarkPlusIcon data-icon="inline-start" aria-hidden="true" />
              {text("rule.saveFromAnswer")}
            </Button>
          </div>
        </div>
      ) : null}
      {turn.status === "failed" ? (
        <PanelNotice
          tone="danger"
          role="alert"
          action={
            <>
              {turn.issue?.code.startsWith("model-") ? (
                <Button type="button" variant="outline" onClick={actions.onOpenModels}>
                  {text(turn.issue.code === "model-not-selected" ? "model.choose" : "model.change")}
                </Button>
              ) : null}
              {askAgain}
            </>
          }
        >
          {libraryIssueText(intl, turn.issue?.code ?? "internal")}
        </PanelNotice>
      ) : null}
      {turn.status === "cancelled" ? (
        <PanelNotice tone="neutral" action={askAgain}>
          {text("answer.cancelled")}
        </PanelNotice>
      ) : null}
    </article>
  );
}

function TurnProgress({ turn, onStop }: { turn: LibraryTurn; onStop: () => void }) {
  const { intl } = useMcodeIntl();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  // 网页版的时钟可能比运行 mcode 的电脑慢，不显示负数。
  const seconds = Math.max(0, Math.floor((now - turn.createdAt) / 1_000));
  return (
    <div className="flex items-center gap-2 text-ui-base text-foreground-subtle">
      <Spinner aria-hidden="true" role={undefined} />
      <span role="status">
        {intl.formatMessage({ id: `library.answer.stage.${turn.stage ?? "searching"}` })}
      </span>
      <span className="text-ui-sm tabular-nums text-foreground-subtlest" aria-hidden="true">
        {intl.formatMessage({ id: "library.answer.elapsed" }, { seconds })}
      </span>
      <Button
        type="button"
        variant="outline"
        className="ml-auto"
        data-testid={TID_LIBRARY_ANSWER_STOP}
        onClick={onStop}
      >
        <SquareIcon data-icon="inline-start" className="fill-current" aria-hidden="true" />
        {intl.formatMessage({ id: "library.answer.stop" })}
      </Button>
    </div>
  );
}

function CopyAnswerButton({ turn }: { turn: LibraryTurn }) {
  const { intl } = useMcodeIntl();
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );
  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(buildAnswerCopyText(turn, intl));
    } catch {
      toast(intl.formatMessage({ id: "library.answer.copyFailed" }), { variant: "warning" });
      return;
    }
    setCopied(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS);
  }, [intl, turn]);
  const Icon = copied ? CheckIcon : CopyIcon;
  return (
    <Button
      type="button"
      variant="ghost"
      className="text-foreground-subtle"
      data-testid={TID_LIBRARY_ANSWER_COPY}
      onClick={() => void copy()}
    >
      <Icon data-icon="inline-start" aria-hidden="true" />
      {intl.formatMessage({ id: copied ? "library.answer.copied" : "library.answer.copy" })}
    </Button>
  );
}
