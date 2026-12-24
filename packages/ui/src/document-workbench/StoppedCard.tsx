import { useState } from "react";
import { PlayIcon } from "lucide-react";
import type { AssistantStop, AssistantTask } from "@mcode/shared";
import {
  TID_ASSISTANT_FINISH,
  TID_ASSISTANT_GRANT,
  TID_ASSISTANT_RESUME,
  TID_ASSISTANT_STOPPED,
} from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import {
  useConnectorAccountName,
  useGrantRequest,
  useHasGrants,
  type ConnectorSignInRequest,
} from "@/connectors/index.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { libraryIssueText } from "@/library/index.js";
import { AgreedPlan } from "./AgreedPlan.js";
import { CARD_FOCUS_CLASS } from "./cardFocus.js";
import { ChangesDialog, type ChangesFilter } from "./ChangesDialog.js";
import { ReadingNote } from "./ReadingNote.js";
import { ResultActions, resultHeadline, UndoNotes } from "./ResultCard.js";
import { UnsureChanges } from "./UnsureChanges.js";
import type { TaskActions } from "./useTaskActions.js";
import { IssueNote } from "./IssueNote.js";
import { useWorkbenchText } from "./workbenchText.js";

/** 停住了：写明为什么、做到哪里，接着做、不做了，还是退回。 */
export function StoppedCard({
  task,
  stop,
  actions,
  account,
  onSignIn,
  onGrant,
  onChooseModel,
  onOpenDocument,
  onReloadPage,
}: {
  task: AssistantTask;
  stop: AssistantStop;
  actions: TaskActions;
  /** 停住的那一篇用的是哪个账号；不知道时为 null。 */
  account: ConnectorSignInRequest | null;
  /** 停住是因为登录过期时，去重新登录；不知道是哪个账号时为 null。 */
  onSignIn: (() => void) | null;
  /** 停住是因为少一项授权时，补上就接着做。 */
  onGrant(request: ConnectorSignInRequest): void;
  onChooseModel(): void;
  onOpenDocument(url: string): void;
  onReloadPage: (() => void) | null;
}) {
  const workbench = useWorkbenchText();
  const { text, count, counted, did, list, moment } = workbench;
  const [changesView, setChangesView] = useState<ChangesFilter | null>(null);
  const { done, skipped, planned } = task.progress;
  const remaining = Math.max(0, planned - done - skipped);
  const retryAt = stop.reason === "connector" ? stop.issue.retryAt : undefined;
  const progress = task.undoing
    ? [text("progress.undoingCount", { done: count(done), planned: count(planned) })]
    : [
        task.result ? resultHeadline(task, workbench) : null,
        remaining > 0 ? counted("stopped.remaining", remaining) : null,
        retryAt ? text("stopped.retryAt", { time: moment(retryAt) }) : null,
      ].filter((part) => part !== null);
  const kept = task.undoing
    ? []
    : (task.plan?.items ?? []).flatMap((item) =>
        item.applied > 0 ? [did(item, item.applied)] : [],
      );
  // 还在读的时候停住的：写明读到了哪里。
  const partlyRead =
    planned === 0 ? task.documents.filter(({ coverage }) => coverage.read > 0) : [];
  const lacking = useLackingGrant(stop, account);
  const now = useAccountNow(stop, account);
  const canSignIn = now === "signed-out" && onSignIn !== null;
  const isFixable = canSignIn || lacking !== null;
  return (
    <section
      className={cn(
        "flex min-h-0 flex-col gap-2.5 overflow-y-auto rounded-xl border border-card-border bg-card p-3",
        CARD_FOCUS_CLASS,
      )}
      aria-label={text("stopped.title")}
      data-testid={TID_ASSISTANT_STOPPED}
      data-reason={stop.reason}
    >
      <div className="flex min-w-0 flex-col gap-0.5" role="status">
        <h3 className="text-ui-base font-medium break-words text-foreground">
          {text(task.undoing ? "stopped.undoing" : `stopped.${stop.reason}`)}
        </h3>
        <StopReason
          stop={stop}
          connector={account?.connectorId ?? null}
          grant={lacking?.name ?? null}
          now={now}
        />
        {progress.length > 0 ? (
          <p className="text-ui-sm break-words text-foreground-subtle">{progress.join(" · ")}</p>
        ) : null}
      </div>
      {partlyRead.map(({ number, title, coverage }) => (
        <ReadingNote key={number} title={title} coverage={coverage} />
      ))}
      {(task.result?.counts.unknown ?? 0) > 0 ? (
        <UnsureChanges task={task} actions={actions} onOpenDocument={onOpenDocument} />
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {canSignIn ? (
          <Button type="button" onClick={onSignIn}>
            {text("signIn.again")}
          </Button>
        ) : null}
        {lacking ? (
          <Button
            type="button"
            disabled={actions.pending}
            data-testid={TID_ASSISTANT_GRANT}
            onClick={() => onGrant(lacking.request)}
          >
            {text("grant.action", { grants: lacking.name })}
          </Button>
        ) : null}
        {stop.reason === "model" ? (
          <Button type="button" variant="outline" onClick={onChooseModel}>
            {text("model.change")}
          </Button>
        ) : null}
        <Button
          type="button"
          variant={isFixable ? "outline" : "default"}
          disabled={actions.pending}
          data-testid={TID_ASSISTANT_RESUME}
          onClick={() => actions.resume(task)}
        >
          <PlayIcon data-icon="inline-start" className="fill-current" aria-hidden="true" />
          {text(task.undoing ? "stopped.resumeUndo" : "stopped.resume")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={actions.pending}
          data-testid={TID_ASSISTANT_FINISH}
          onClick={() => actions.finish(task)}
        >
          {text(
            task.undoing ? "stopped.finishUndo" : task.result ? "stopped.finish" : "stopped.giveUp",
          )}
        </Button>
        <ResultActions
          task={task}
          actions={actions}
          locked={false}
          onOpenChanges={() => setChangesView("all")}
          onReloadPage={onReloadPage}
        />
      </div>
      {/* “不做了”容易被当成恢复原样，写明已经改的还在。 */}
      {kept.length > 0 ? (
        <p className="text-ui-sm break-words text-foreground-subtle">
          {text((task.result?.undo.values ?? 0) > 0 ? "stopped.kept" : "stopped.keptOnly", {
            done: list(kept),
          })}
        </p>
      ) : null}
      {task.result ? <UndoNotes task={task} result={task.result} /> : null}
      <AgreedPlan task={task} />
      <ChangesDialog
        task={task}
        view={changesView}
        actions={actions}
        canUndo={false}
        onClose={() => setChangesView(null)}
        onOpenDocument={onOpenDocument}
      />
    </section>
  );
}

/** 停住是因为少了哪一项授权，补上就能接着做；不是，或补这一项没有用时为 null。 */
function useLackingGrant(stop: AssistantStop, account: ConnectorSignInRequest | null) {
  const grantRequest = useGrantRequest();
  if (stop.reason !== "connector" || stop.issue.code !== "permission-missing" || !account)
    return null;
  return grantRequest(account.connectorId, account.accountId, stop.issue.detail);
}

/** 后面三种是停住的原因已经不在了，只差点一下继续。 */
type AccountNow = "signed-out" | "signed-in" | "granted" | "session-replaced";

/**
 * 因为账号停住的，账号现在怎么样了；说不准时为 null，照停住时的原因写。那个原因不会变：只看它，刚重新登录完
 * 的人看到的还是“登录已失效”，后来退出了登录的又只叫他去补授权，没有地方可点。
 */
function useAccountNow(
  stop: AssistantStop,
  account: ConnectorSignInRequest | null,
): AccountNow | null {
  const hasGrants = useHasGrants();
  const accountName = useConnectorAccountName();
  if (stop.reason !== "connector") return null;
  const { code, detail } = stop.issue;
  // 补授权会换掉正在用的登录，读写到一半的请求因此断开。退出或重启是另一种停住，不在这里。
  if (code === "interrupted") return "session-replaced";
  if (!account || (code !== "signed-out" && code !== "permission-missing")) return null;
  // 还没读到账号、账号已经移除的，不能说成登录失效。
  const isKnown = account.accountId !== null && accountName(account.accountId) !== null;
  if (!hasGrants({ ...account, grants: null }))
    return code === "signed-out" || isKnown ? "signed-out" : null;
  if (code === "signed-out") return "signed-in";
  return detail && hasGrants({ ...account, grants: [detail] }) ? "granted" : null;
}

function StopReason({
  stop,
  connector,
  grant,
  now,
}: {
  stop: AssistantStop;
  connector: string | null;
  /** 只差这一项授权时，它叫什么。 */
  grant: string | null;
  now: AccountNow | null;
}) {
  const { intl } = useMcodeIntl();
  const { text, title } = useWorkbenchText();
  if (stop.reason === "connector") {
    const { issue } = stop;
    return (
      <p className="text-ui-sm break-words text-foreground">
        <span>
          {text("stopped.at", {
            title: stop.document ? title(stop.document) : text("stopped.thisDocument"),
          })}
        </span>
        {now === "signed-out" ? (
          <IssueNote issue={issue.code === now ? issue : { code: now }} connector={connector} />
        ) : now ? (
          text(`stopped.settled.${now}`)
        ) : grant ? (
          text("stopped.needsGrant", { grants: grant })
        ) : (
          <IssueNote issue={issue} connector={connector} />
        )}
      </p>
    );
  }
  if (stop.reason === "model")
    return (
      <p className="text-ui-sm break-words text-foreground">
        {libraryIssueText(intl, stop.issue.code)}
      </p>
    );
  // 用户自己点的停止不用再解释。
  if (stop.reason === "user") return null;
  return (
    <p className="text-ui-sm break-words text-foreground">
      {text(`stopped.${stop.reason}.description`)}
    </p>
  );
}
