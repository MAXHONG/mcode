import { useMemo, useState } from "react";
import { BotIcon, PlusIcon, TriangleAlertIcon } from "lucide-react";
import { INBOX_BROADCAST_CHANNEL, type IInboxAgentsService } from "@mcode/services";
import type { AgentContact } from "@mcode/shared";
import { TID_INBOX_AGENT_ADD, TID_INBOX_AGENT_CONTACT, testId } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelEmpty, useServiceQuery } from "@/panel-kit/index.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { InboxAgentSearchDialog } from "./InboxAgentSearchDialog.js";
import { InboxAgentThread } from "./InboxAgentThread.js";
import { reportInboxFailure, useInboxErrorToast } from "./inboxErrors.js";
import { useInboxFormats } from "./inboxFormat.js";
import { InboxIssueText } from "./InboxIssueText.js";
import { useInboxMemory } from "./inboxMemory.js";
import { useInboxPage } from "./inboxContext.js";
import { useInboxText } from "./inboxText.js";
import { useInboxServices } from "./useInboxServices.js";
import { useSelectionFocus } from "./useSelectionFocus.js";

/** 向公司里的机器人、数字员工提问（实验）。左边是选定过的，右边是问答。 */
export function InboxAgentsTab({ agents }: { agents: IInboxAgentsService }) {
  const { intl } = useMcodeIntl();
  const text = useInboxText();
  const { overview } = useInboxPage();
  const { broadcast } = useInboxServices();
  const showError = useInboxErrorToast();
  const requestConfirmation = useConfirmDialog();
  const [contactId, setContactId] = useInboxMemory("agentContact", null);
  const [adding, setAdding] = useState(false);
  const load = useMemo(() => () => agents.listContacts(), [agents]);
  const list = useServiceQuery(load, {
    broadcast,
    channel: INBOX_BROADCAST_CHANNEL,
    active: true,
    report: (error) => reportInboxFailure("agent-contacts", error),
  });
  const contacts = list.data ?? [];
  const contact = contacts.find((item) => item.id === contactId) ?? null;
  const focus = useSelectionFocus(contact?.id ?? null);
  const supported = overview.accounts.some((account) => account.agents && account.canSend);

  const remove = async (target: AgentContact) => {
    const confirmed = await requestConfirmation({
      title: text("agents.removeTitle", { name: target.name }),
      description: text("agents.removeDescription"),
      confirmLabel: text("agents.remove"),
      cancelLabel: intl.formatMessage({ id: "common.cancel" }),
      confirmVariant: "destructive",
    });
    if (!confirmed) return;
    try {
      await agents.removeContact({ contactId: target.id });
      setContactId(null);
      await list.refresh();
    } catch (error) {
      showError("agent-remove", error);
    }
  };
  const addButton = (
    <Button
      type="button"
      variant="outline"
      size="lg"
      data-testid={TID_INBOX_AGENT_ADD}
      onClick={() => setAdding(true)}
    >
      <PlusIcon data-icon="inline-start" aria-hidden="true" />
      {text("agents.add")}
    </Button>
  );
  const dialog = adding ? (
    <InboxAgentSearchDialog
      agents={agents}
      onClose={() => setAdding(false)}
      onAdded={async (added) => {
        await list.refresh();
        setContactId(added.id);
        setAdding(false);
      }}
    />
  ) : null;

  if (!list.data) {
    return list.issue ? (
      <PanelEmpty icon={TriangleAlertIcon} title={text("list.loadFailed")}>
        <p className="text-ui-sm text-foreground-subtle">
          <InboxIssueText issue={list.issue} />
        </p>
        <Button
          type="button"
          variant="outline"
          size="lg"
          className="mt-1"
          onClick={() => void list.refresh()}
        >
          {intl.formatMessage({ id: "common.retry" })}
        </Button>
      </PanelEmpty>
    ) : (
      <p className="m-auto text-ui-sm text-foreground-subtle" role="status">
        {intl.formatMessage({ id: "common.loading" })}
      </p>
    );
  }
  if (contacts.length === 0) {
    return (
      <>
        <PanelEmpty
          icon={BotIcon}
          title={text("agents.empty")}
          description={text(supported ? "agents.emptyDescription" : "agents.unsupported")}
        >
          {supported ? <div className="mt-1">{addButton}</div> : null}
        </PanelEmpty>
        {dialog}
      </>
    );
  }
  return (
    <>
      <div
        ref={focus.list}
        tabIndex={-1}
        className={cn(
          "outline-none flex min-h-0 min-w-0 flex-1 flex-col @3xl/inbox:w-72 @3xl/inbox:flex-none @3xl/inbox:border-r @3xl/inbox:border-border",
          contact && "@max-3xl/inbox:hidden",
        )}
      >
        <ul className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2">
          {contacts.map((item) => (
            <li key={item.id}>
              <ContactRow
                contact={item}
                active={item.id === contactId}
                onSelect={() => setContactId(item.id)}
              />
            </li>
          ))}
        </ul>
        {supported ? (
          <div className="shrink-0 border-t border-border p-3 [&>button]:w-full">{addButton}</div>
        ) : null}
      </div>
      <div
        ref={focus.detail}
        role="region"
        aria-label={contact?.name ?? text("agents.pick")}
        tabIndex={-1}
        className={cn(
          "min-h-0 min-w-0 flex-1 flex-col outline-none",
          contact ? "flex" : "hidden @3xl/inbox:flex",
        )}
      >
        {contact ? (
          <InboxAgentThread
            key={contact.id}
            agents={agents}
            contact={contact}
            onBack={() => setContactId(null)}
            onRemove={() => void remove(contact)}
          />
        ) : (
          <PanelEmpty icon={BotIcon} title={text("agents.pick")} />
        )}
      </div>
      {dialog}
    </>
  );
}

function ContactRow({
  contact,
  active,
  onSelect,
}: {
  contact: AgentContact;
  active: boolean;
  onSelect: () => void;
}) {
  const text = useInboxText();
  const formats = useInboxFormats();
  const { productName } = useInboxPage();
  return (
    <button
      type="button"
      aria-current={active ? "true" : undefined}
      data-testid={testId(TID_INBOX_AGENT_CONTACT, contact.id)}
      data-item-id={contact.id}
      className={cn(
        "flex w-full flex-col gap-0.5 rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-input-border-focused",
        active ? "border-border bg-selected" : "border-transparent hover:bg-hover",
      )}
      onClick={onSelect}
    >
      <span className="w-full truncate text-ui-base font-medium text-foreground">
        {contact.name}
      </span>
      <span className="w-full truncate text-ui-sm text-foreground-subtle">
        {[
          productName(contact.connectorId),
          contact.code,
          contact.lastAskedAt === null
            ? null
            : text("agents.lastAsked", { time: formats.brief(contact.lastAskedAt) }),
        ]
          .filter(Boolean)
          .join(" · ")}
      </span>
    </button>
  );
}
