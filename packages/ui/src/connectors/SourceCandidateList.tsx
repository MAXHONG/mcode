import { useId } from "react";
import { FileTextIcon, FolderIcon, LibraryBigIcon, type LucideIcon } from "lucide-react";
import type { ConnectorSourceCandidate } from "@mcode/shared";
import {
  TID_CONNECTIONS_PICKER_ITEM,
  TID_CONNECTIONS_PICKER_MORE,
  testId,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelChip, PanelNotice } from "@/panel-kit/index.js";
import { useConnections } from "./connectionsController.js";
import { connectorIssueText } from "./connectorErrors.js";
import { useAccountName } from "./connectorText.js";
import type { GrantGap } from "./useGrantGap.js";
import type { SourceCandidates } from "./useSourceCandidates.js";
import { WaitingText } from "./WaitingText.js";

const KIND_ICON: Record<ConnectorSourceCandidate["kind"], LucideIcon> = {
  library: LibraryBigIcon,
  folder: FolderIcon,
  document: FileTextIcon,
};

export function SourceCandidateList({
  candidates,
  grantGap,
  isChecked,
  canStop,
  disabled,
  onChoose,
}: {
  candidates: SourceCandidates;
  grantGap: GrantGap | null;
  isChecked(candidate: ConnectorSourceCandidate): boolean;
  /** 正在同步的也能取消勾选。 */
  canStop: boolean;
  disabled: boolean;
  onChoose(candidate: ConnectorSourceCandidate, checked: boolean): void;
}) {
  const { intl } = useMcodeIntl();
  const text = (id: string) => intl.formatMessage({ id: `connections.picker.${id}` });
  const headingId = useId();
  const { items, loading, issue, hasMore, loadMore } = candidates;
  const lacksGrant = issue === "permission-missing" || (hasMore && grantGap?.hidesSources);
  const gap = lacksGrant ? grantGap : null;

  return (
    <div className="flex flex-col gap-2">
      <h4 id={headingId} className="text-ui-base font-medium text-foreground">
        {text("list")}
      </h4>
      {items.length > 0 ? (
        <ul
          aria-labelledby={headingId}
          className="max-h-72 divide-y divide-border overflow-y-auto rounded-xl border border-border"
        >
          {items.map((candidate) => (
            <CandidateRow
              key={candidate.remoteId}
              candidate={candidate}
              checked={isChecked(candidate)}
              // 查不到是哪个来源的没法停。
              locked={candidate.added && !(canStop && candidate.sourceId)}
              disabled={disabled}
              onChoose={onChoose}
            />
          ))}
        </ul>
      ) : null}
      {loading ? (
        <WaitingText className="py-2">{text("loading")}</WaitingText>
      ) : gap ? (
        <PanelNotice
          tone={gap.request ? "warning" : "neutral"}
          role="alert"
          action={
            gap.request ? (
              <Button type="button" variant="outline" onClick={gap.request}>
                {intl.formatMessage({ id: "connections.grant.request" })}
              </Button>
            ) : null
          }
        >
          <p>{gap.message}</p>
          {gap.linkStillWorks ? <p>{text("linkInstead")}</p> : null}
        </PanelNotice>
      ) : issue ? (
        <PanelNotice
          tone="warning"
          role="alert"
          action={
            <Button type="button" variant="outline" onClick={loadMore}>
              {intl.formatMessage({ id: "common.retry" })}
            </Button>
          }
        >
          {items.length > 0 ? `${text("listIncomplete")} ` : null}
          {connectorIssueText(intl, issue)}
        </PanelNotice>
      ) : hasMore ? (
        <Button
          type="button"
          variant="outline"
          className="self-start"
          data-testid={TID_CONNECTIONS_PICKER_MORE}
          onClick={loadMore}
        >
          {text("more")}
        </Button>
      ) : items.length === 0 ? (
        <p className="text-ui-base text-foreground-subtle">{text("empty")}</p>
      ) : null}
    </div>
  );
}

/** 另一个账号已经在同步同一处。不拦着：两个账号能看到的文档可能不一样。 */
function SharedHint({ accountId }: { accountId: string }) {
  const { intl } = useMcodeIntl();
  const { overview } = useConnections();
  const nameOf = useAccountName();
  const account = overview.accounts.find(({ id }) => id === accountId);
  return account ? (
    <span className="block break-words text-ui-sm text-warning-surface-foreground">
      {intl.formatMessage(
        { id: "connections.picker.addedByOther" },
        { name: nameOf(account).full },
      )}
    </span>
  ) : null;
}

function CandidateRow({
  candidate,
  checked,
  locked,
  disabled,
  onChoose,
}: {
  candidate: ConnectorSourceCandidate;
  checked: boolean;
  /** 已经添加，不能在这里取消。 */
  locked: boolean;
  disabled: boolean;
  onChoose(candidate: ConnectorSourceCandidate, checked: boolean): void;
}) {
  const { intl } = useMcodeIntl();
  const id = useId();
  const Icon = KIND_ICON[candidate.kind];
  const kind = intl.formatMessage({ id: `connections.picker.kind.${candidate.kind}` });
  return (
    <li className="has-enabled:hover:bg-hover">
      <label
        htmlFor={id}
        className="flex items-start gap-3 px-3 py-2"
        data-testid={testId(TID_CONNECTIONS_PICKER_ITEM, candidate.remoteId)}
      >
        <Checkbox
          id={id}
          className="mt-0.5"
          checked={checked}
          disabled={disabled || locked}
          onCheckedChange={(value) => onChoose(candidate, value === true)}
        />
        <Icon className="mt-0.5 size-4 shrink-0 text-foreground-subtle" aria-label={kind} />
        <span className="min-w-0 flex-1">
          <span className="block break-words text-ui-base text-foreground">{candidate.name}</span>
          {candidate.detail ? (
            <span className="block break-words text-ui-sm text-foreground-subtle">
              {candidate.detail}
            </span>
          ) : null}
          {!candidate.added && candidate.addedByAccountId ? (
            <SharedHint accountId={candidate.addedByAccountId} />
          ) : null}
        </span>
        {locked ? (
          <PanelChip>{intl.formatMessage({ id: "connections.picker.already" })}</PanelChip>
        ) : null}
      </label>
    </li>
  );
}
