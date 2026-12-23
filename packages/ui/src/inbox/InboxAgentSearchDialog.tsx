import { useState } from "react";
import type { IInboxAgentsService } from "@mcode/services";
import {
  INBOX_LIMITS,
  type AgentCandidate,
  type AgentContact,
  type InboxIssue,
} from "@mcode/shared";
import {
  TID_INBOX_AGENT_CANDIDATE,
  TID_INBOX_AGENT_SEARCH,
  TID_INBOX_AGENT_SEARCH_DIALOG,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { SettingsSearchInput } from "@/settings/SettingsSearchInput.js";
import { InboxAccountSelect } from "./InboxAccountSelect.js";
import { InboxDialog } from "./InboxDialog.js";
import { reportInboxFailure, useInboxErrorToast } from "./inboxErrors.js";
import { InboxIssueText } from "./InboxIssueText.js";
import { useInboxPage } from "./inboxContext.js";
import { useInboxText } from "./inboxText.js";

type SearchState =
  | { status: "idle" | "searching" }
  | { status: "failed"; issue: InboxIssue }
  | { status: "done"; accountId: string; items: AgentCandidate[]; more: boolean };

/** 平台只能按名字搜，不能列全。按回车或点按钮才搜，不边打边搜，免得用掉平台的次数。 */
export function InboxAgentSearchDialog({
  agents,
  onClose,
  onAdded,
}: {
  agents: IInboxAgentsService;
  onClose: () => void;
  onAdded: (contact: AgentContact) => Promise<void>;
}) {
  const { intl } = useMcodeIntl();
  const text = useInboxText();
  const { overview } = useInboxPage();
  const showError = useInboxErrorToast();
  const accounts = overview.accounts.filter((account) => account.agents && account.canSend);
  const [accountId, setAccountId] = useState(accounts[0]?.accountId ?? null);
  const [query, setQuery] = useState("");
  const [state, setState] = useState<SearchState>({ status: "idle" });
  const [adding, setAdding] = useState(false);
  const wanted = query.trim();
  const searching = state.status === "searching";
  const label = text("agents.search");

  const search = async () => {
    if (!accountId || !wanted || searching) return;
    setState({ status: "searching" });
    try {
      const result = await agents.searchAgents({ accountId, query: wanted });
      setState({ status: "done", accountId, ...result });
    } catch (error) {
      setState({ status: "failed", issue: reportInboxFailure("agent-search", error) });
    }
  };
  const add = async (candidate: AgentCandidate, from: string) => {
    setAdding(true);
    try {
      await onAdded(await agents.addContact({ accountId: from, agentId: candidate.agentId }));
    } catch (error) {
      showError("agent-add", error);
      setAdding(false);
    }
  };

  return (
    <InboxDialog
      open
      onClose={onClose}
      title={text("agents.add")}
      description={text("agents.addDescription")}
      testId={TID_INBOX_AGENT_SEARCH_DIALOG}
      footer={
        <Button type="button" variant="outline" size="lg" onClick={onClose}>
          {intl.formatMessage({ id: "common.close" })}
        </Button>
      }
    >
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void search();
        }}
      >
        {accounts.length > 1 ? (
          <InboxAccountSelect
            allowAny={false}
            accounts={accounts}
            className="w-40 min-w-0"
            value={accountId}
            onChange={setAccountId}
          />
        ) : null}
        <SettingsSearchInput
          autoFocus
          containerClassName="min-w-44 flex-1"
          className="h-8 rounded-lg compact-web:text-mobile-input-safe"
          value={query}
          maxLength={INBOX_LIMITS.maxQueryChars}
          onChange={(event) => setQuery(event.target.value)}
          onClear={() => setQuery("")}
          clearLabel={intl.formatMessage({ id: "settings.search.clear" })}
          placeholder={label}
          aria-label={label}
          data-testid={TID_INBOX_AGENT_SEARCH}
        />
        <Button type="submit" variant="outline" size="lg" disabled={!wanted || searching}>
          {text("agents.searchAction")}
        </Button>
      </form>
      <div className="min-h-24" aria-live="polite">
        {state.status === "searching" ? (
          <p className="text-ui-sm text-foreground-subtle">{text("agents.searching")}</p>
        ) : state.status === "failed" ? (
          <p className="text-ui-sm text-destructive">
            <InboxIssueText issue={state.issue} />
          </p>
        ) : state.status === "done" ? (
          <>
            {state.items.length > 0 ? (
              <ul className="flex flex-col divide-y divide-border rounded-xl border border-border bg-card">
                {state.items.map((candidate) => (
                  <li
                    key={candidate.agentId}
                    className="flex items-center gap-3 px-3 py-2"
                    data-testid={TID_INBOX_AGENT_CANDIDATE}
                  >
                    <div className="min-w-0 flex-1">
                      <p className="text-ui-base font-medium [overflow-wrap:anywhere] text-foreground">
                        {candidate.name}
                      </p>
                      {candidate.code ? (
                        <p className="text-ui-sm break-all text-foreground-subtle">
                          {text("agents.code", { code: candidate.code })}
                        </p>
                      ) : null}
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="lg"
                      disabled={candidate.added || adding}
                      onClick={() => void add(candidate, state.accountId)}
                    >
                      {text(candidate.added ? "agents.added" : "agents.choose")}
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-ui-sm text-foreground-subtle">{text("agents.noMatch")}</p>
            )}
            {state.more ? (
              <p className="mt-2 text-ui-sm text-foreground-subtle">{text("agents.more")}</p>
            ) : null}
          </>
        ) : null}
      </div>
    </InboxDialog>
  );
}
