import { useId, useState } from "react";
import type { InboxSettings } from "@mcode/shared";
import { TID_INBOX_SETUP, testId } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Checkbox } from "@/components/ui/checkbox.js";
import {
  ConnectorIssueText,
  ConnectorMark,
  useConnectorsSummary,
  type ConnectorSignInRequest,
  type MessagesCandidate,
} from "@/connectors/index.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { useInboxText } from "./inboxText.js";

/** 第一次打开收件箱：写清楚会收什么、存在哪里、要不要下载，点一次就开始。 */
export function InboxSetup({
  candidates,
  settings,
  onEnable,
}: {
  candidates: readonly MessagesCandidate[];
  settings: Pick<InboxSettings, "model" | "retentionDays">;
  onEnable: (request: ConnectorSignInRequest) => void;
}) {
  const text = useInboxText();
  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid={TID_INBOX_SETUP}>
      <div className="mx-auto flex min-h-full w-full max-w-xl flex-col justify-center gap-5 px-4 py-8">
        <div className="flex flex-col gap-1">
          <h1 className="text-ui-lg font-semibold text-foreground">{text("setup.title")}</h1>
          <p className="text-ui-base text-foreground-subtle">{text("setup.description")}</p>
          <p className="text-ui-sm text-foreground-subtle">
            {text(settings.model ? "setup.storedWithModel" : "setup.storedNoModel", {
              days: settings.retentionDays,
            })}
          </p>
        </div>
        <ul className="flex flex-col gap-3">
          {candidates.map((candidate) => (
            <SetupAccount key={candidate.accountId} candidate={candidate} onEnable={onEnable} />
          ))}
        </ul>
      </div>
    </div>
  );
}

function SetupAccount({
  candidate,
  onEnable,
}: {
  candidate: MessagesCandidate;
  onEnable: (request: ConnectorSignInRequest) => void;
}) {
  const text = useInboxText();
  const { nameOf } = useConnectorsSummary();
  const id = useId();
  const { accountId, connectorId, reply, setup, blocked } = candidate;
  const [withReply, setWithReply] = useState(reply?.chosen ?? false);
  const enable = () =>
    onEnable({
      connectorId,
      accountId,
      grants: [...candidate.grants, ...(reply && withReply ? reply.grants : [])],
    });

  return (
    <li
      aria-labelledby={`${id}-name`}
      className="flex flex-col gap-3 rounded-xl border border-card-border bg-card p-4"
      data-testid={testId(TID_INBOX_SETUP, `account-${accountId}`)}
    >
      <div className="flex min-w-0 items-center gap-3">
        <ConnectorMark connectorId={connectorId} className="size-6 shrink-0" />
        <div className="flex min-w-0 flex-col">
          <h2 id={`${id}-name`} className="text-ui-base font-medium text-foreground">
            {nameOf(connectorId)}
          </h2>
          <p className="truncate text-ui-sm text-foreground-subtle" title={candidate.accountName}>
            {candidate.accountName}
          </p>
        </div>
      </div>
      {blocked ? (
        <PanelNotice tone="warning">
          <p className="font-medium">{text("setup.blocked")}</p>
          <div>
            <ConnectorIssueText issue={blocked} />
          </div>
        </PanelNotice>
      ) : null}
      <p className="text-ui-sm whitespace-pre-line text-foreground-subtle">
        {candidate.description}
      </p>
      {reply ? (
        <div className="flex gap-2">
          <Checkbox
            id={`${id}-reply`}
            className="mt-0.5"
            checked={withReply}
            aria-describedby={`${id}-reply-note`}
            data-testid={testId(TID_INBOX_SETUP, `reply-${accountId}`)}
            onCheckedChange={(checked) => setWithReply(checked === true)}
          />
          <div className="flex min-w-0 flex-col gap-0.5 text-ui-sm">
            <label htmlFor={`${id}-reply`} className="text-foreground">
              {text("setup.reply")}
            </label>
            <span id={`${id}-reply-note`} className="whitespace-pre-line text-foreground-subtle">
              {reply.description}
            </span>
          </div>
        </div>
      ) : null}
      {setup ? (
        <p className="text-ui-sm whitespace-pre-line text-foreground-subtle">{setup}</p>
      ) : null}
      <div>
        <Button
          type="button"
          size="lg"
          data-testid={testId(TID_INBOX_SETUP, `enable-${accountId}`)}
          onClick={enable}
        >
          {text(blocked ? "setup.retry" : "setup.enable")}
        </Button>
      </div>
    </li>
  );
}
