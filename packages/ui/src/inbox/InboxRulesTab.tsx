import { useState } from "react";
import { PencilIcon, PlusIcon, ReplyIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react";
import type { IInboxSettingsService } from "@mcode/services";
import { INBOX_LIMITS, type InboxAutoReplyEdit, type InboxAutoReplyRule } from "@mcode/shared";
import {
  TID_INBOX_RULE,
  TID_INBOX_RULE_CREATE,
  TID_INBOX_RULE_EDIT,
  TID_INBOX_RULE_ENABLE_CONFIRM,
  TID_INBOX_RULE_ENABLE_DIALOG,
  TID_INBOX_RULE_REMOVE,
  TID_INBOX_RULE_SWITCH,
  testId,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Switch } from "@/components/ui/switch.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelEmpty, PanelIconButton, PanelNotice } from "@/panel-kit/index.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { InboxDialog } from "./InboxDialog.js";
import { useInboxErrorToast } from "./inboxErrors.js";
import { useInboxFormats } from "./inboxFormat.js";
import { InboxIssueText } from "./InboxIssueText.js";
import { useInboxPage } from "./inboxContext.js";
import { InboxPlainText } from "./InboxPlainText.js";
import { InboxRuleDialog } from "./InboxRuleDialog.js";
import { InboxSectionPage } from "./InboxSectionPage.js";
import { useConversationTitle, useInboxText } from "./inboxText.js";
import { useRuleText } from "./ruleText.js";
import type { InboxRuleList } from "./useInboxRules.js";
import { useReadingPause } from "./useReadingPause.js";

/** 固定自动回复：文字由用户写好，AI 不参与。唯一不逐条确认的发送，因此开启前再确认一次。 */
export function InboxRulesTab({
  service,
  list,
}: {
  service: IInboxSettingsService;
  list: InboxRuleList;
}) {
  const { intl } = useMcodeIntl();
  const text = useInboxText();
  const { overview } = useInboxPage();
  const showError = useInboxErrorToast();
  const requestConfirmation = useConfirmDialog();
  const [editing, setEditing] = useState<InboxAutoReplyRule | "new" | null>(null);
  const [enabling, setEnabling] = useState<InboxAutoReplyRule | null>(null);

  const edit = async (action: string, input: InboxAutoReplyEdit): Promise<boolean> => {
    try {
      list.accept(await service.editRule(input));
      return true;
    } catch (error) {
      showError(action, error);
      void list.refresh();
      return false;
    }
  };
  const remove = async (rule: InboxAutoReplyRule) => {
    const confirmed = await requestConfirmation({
      title: text("rules.removeTitle", { name: rule.name }),
      description: text("rules.removeDescription"),
      confirmLabel: intl.formatMessage({ id: "common.delete" }),
      cancelLabel: intl.formatMessage({ id: "common.cancel" }),
      confirmVariant: "destructive",
    });
    if (confirmed) await edit("rule-remove", { kind: "remove", ruleId: rule.id });
  };

  const canSend = overview.accounts.some((account) => account.canSend);
  const full = (list.data?.length ?? 0) >= INBOX_LIMITS.maxAutoReplyRules;
  const create = canSend ? (
    <Button
      type="button"
      variant="outline"
      size="lg"
      disabled={list.data === null || full}
      data-testid={TID_INBOX_RULE_CREATE}
      onClick={() => setEditing("new")}
    >
      <PlusIcon data-icon="inline-start" aria-hidden="true" />
      {text("rules.create")}
    </Button>
  ) : null;

  return (
    <InboxSectionPage description={text("rules.description")} action={create}>
      {list.data === null ? (
        list.issue ? (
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
          <p className="py-10 text-center text-ui-sm text-foreground-subtle" role="status">
            {intl.formatMessage({ id: "common.loading" })}
          </p>
        )
      ) : list.data.length === 0 ? (
        <PanelEmpty
          icon={ReplyIcon}
          title={text("rules.empty")}
          description={text(canSend ? "rules.emptyDescription" : "rules.cannotSend")}
        />
      ) : (
        <ul className="flex flex-col gap-3">
          {list.data.map((rule) => (
            <li key={rule.id}>
              <RuleCard
                rule={rule}
                onEdit={() => setEditing(rule)}
                onRemove={() => void remove(rule)}
                onEnable={() => setEnabling(rule)}
                onDisable={() => edit("rule-disable", { kind: "disable", ruleId: rule.id })}
              />
            </li>
          ))}
        </ul>
      )}
      {full ? (
        <p className="text-ui-sm text-foreground-subtle">
          {text("rules.full", { max: INBOX_LIMITS.maxAutoReplyRules })}
        </p>
      ) : null}
      {editing ? (
        <InboxRuleDialog
          rule={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSave={(rule) =>
            edit("rule-save", {
              kind: "save",
              ruleId: editing === "new" ? null : editing.id,
              rule,
            })
          }
        />
      ) : null}
      {enabling ? (
        <RuleEnableDialog
          rule={list.data?.find((rule) => rule.id === enabling.id) ?? enabling}
          onClose={() => setEnabling(null)}
          onEnable={(rule) =>
            edit("rule-enable", { kind: "enable", ruleId: rule.id, revision: rule.updatedAt })
          }
        />
      ) : null}
    </InboxSectionPage>
  );
}

function RuleCard({
  rule,
  onEdit,
  onRemove,
  onEnable,
  onDisable,
}: {
  rule: InboxAutoReplyRule;
  onEdit: () => void;
  onRemove: () => void;
  onEnable: () => void;
  onDisable: () => Promise<boolean>;
}) {
  const text = useInboxText();
  const formats = useInboxFormats();
  const { showItem } = useInboxPage();
  const [busy, setBusy] = useState(false);
  // 只有因为它停用的才提；用户后来重新开启过的，说明已经核对过。
  const uncertain = rule.stopped?.code === "send-unavailable" ? rule.uncertain : null;
  const toggle = async (enabled: boolean) => {
    if (enabled) return onEnable();
    setBusy(true);
    await onDisable();
    setBusy(false);
  };
  return (
    <article
      className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3"
      data-testid={testId(TID_INBOX_RULE, rule.id)}
    >
      <header className="flex items-center gap-1">
        <h3 className="min-w-0 flex-1 text-ui-base font-semibold [overflow-wrap:anywhere] text-foreground">
          {rule.name}
        </h3>
        <PanelIconButton
          label={text("rules.edit")}
          icon={PencilIcon}
          data-testid={TID_INBOX_RULE_EDIT}
          onClick={onEdit}
        />
        <PanelIconButton
          label={text("rules.remove")}
          icon={Trash2Icon}
          data-testid={TID_INBOX_RULE_REMOVE}
          onClick={onRemove}
        />
        <span className="ml-2 text-ui-sm text-foreground-subtle">
          {text(rule.enabled ? "rules.on" : "rules.off")}
        </span>
        <Switch
          className="ml-1"
          checked={rule.enabled}
          disabled={busy}
          aria-label={text("rules.switch", { name: rule.name })}
          data-testid={TID_INBOX_RULE_SWITCH}
          onCheckedChange={(enabled) => void toggle(enabled)}
        />
      </header>
      {rule.stopped ? (
        <PanelNotice
          tone="warning"
          role="status"
          action={
            uncertain ? (
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="text-foreground"
                onClick={() => showItem(uncertain.itemId)}
              >
                {text("rules.showItem")}
              </Button>
            ) : null
          }
        >
          {text("rules.stopped")}
          <StopReason rule={rule} />
        </PanelNotice>
      ) : null}
      <RuleFacts rule={rule} />
      <p className="text-ui-sm text-foreground-subtle">
        {rule.lastSentAt === null
          ? text("rules.neverSent")
          : text("rules.sent", {
              count: formats.count(rule.sentCount),
              time: formats.moment(rule.lastSentAt),
            })}
      </p>
    </article>
  );
}

function StopReason({ rule }: { rule: InboxAutoReplyRule }) {
  const text = useInboxText();
  const titleOf = useConversationTitle();
  const formats = useInboxFormats();
  const { accountOf, productName } = useInboxPage();
  const { stopped, uncertain } = rule;
  if (!stopped) return null;
  // 这几种原因在别处的说法是对着一次操作说的，放在规则上要另外写。
  switch (stopped.code) {
    case "daily-limit":
      return text("rules.stopped.tooMany");
    case "send-unavailable": {
      const product = productName(accountOf(rule.accountId)?.connectorId ?? "");
      return uncertain
        ? text("rules.stopped.uncertain", {
            time: formats.moment(uncertain.sentAt),
            name: titleOf(uncertain.conversation),
            product,
          })
        : text("rules.stopped.unknown", { product });
    }
    default:
      return <InboxIssueText issue={stopped} />;
  }
}

/** 规则的全部内容，列表和开启前的确认用同一份。 */
function RuleFacts({ rule }: { rule: InboxAutoReplyRule }) {
  const text = useInboxText();
  const ruleText = useRuleText();
  const { accountOf, productName, overview } = useInboxPage();
  const account = accountOf(rule.accountId);
  const facts: Array<[string, string]> = [
    ...(overview.accounts.length > 1 && account
      ? [
          [
            "rules.fact.account",
            [productName(account.connectorId), account.organization ?? account.name]
              .filter(Boolean)
              .join(" · "),
          ] as [string, string],
        ]
      : []),
    ["rules.fact.scope", ruleText.scope(rule)],
    ["rules.fact.schedule", ruleText.schedule(rule)],
    ...(rule.keywords.length > 0
      ? [["rules.fact.keywords", rule.keywords.join(text("rules.separator"))] as [string, string]]
      : []),
    ["rules.fact.interval", ruleText.interval(rule.intervalHours)],
  ];
  return (
    <div className="flex flex-col gap-2">
      <p className="rounded-lg bg-surface px-3 py-2 text-ui-base leading-6 text-foreground select-text">
        <InboxPlainText text={rule.text} />
      </p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-ui-sm">
        {facts.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-foreground-subtle">{text(label)}</dt>
            <dd className="[overflow-wrap:anywhere] text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

/** 和发送确认框同一套规则：内容刚显示或刚换过时不接受确认，确认期间在别处改过就换成最新的再看一遍。 */
function RuleEnableDialog({
  rule,
  onClose,
  onEnable,
}: {
  rule: InboxAutoReplyRule;
  onClose: () => void;
  onEnable: (rule: InboxAutoReplyRule) => Promise<boolean>;
}) {
  const { intl } = useMcodeIntl();
  const text = useInboxText();
  const [busy, setBusy] = useState(false);
  const [openedAt] = useState(rule.updatedAt);
  const paused = useReadingPause(rule.updatedAt);
  const enable = async () => {
    if (busy || paused) return;
    setBusy(true);
    if (await onEnable(rule)) onClose();
    else setBusy(false);
  };
  return (
    <InboxDialog
      open
      onClose={onClose}
      title={text("rules.enableTitle")}
      description={text("rules.enableDescription")}
      testId={TID_INBOX_RULE_ENABLE_DIALOG}
      footer={
        <>
          <Button type="button" variant="outline" size="lg" onClick={onClose}>
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
          <Button
            type="button"
            size="lg"
            disabled={busy}
            // 用 aria-disabled 而不是 disabled：内容换掉时焦点可能正在这个按钮上。
            aria-disabled={paused || undefined}
            className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
            data-testid={TID_INBOX_RULE_ENABLE_CONFIRM}
            onClick={() => void enable()}
          >
            {text("rules.enable")}
          </Button>
        </>
      }
    >
      {rule.updatedAt === openedAt ? null : (
        <PanelNotice tone="warning" role="alert">
          {text("send.changed")}
        </PanelNotice>
      )}
      <RuleFacts rule={rule} />
      <p className="text-ui-sm text-foreground-subtle">{text("rules.enableNote")}</p>
      <p className="text-ui-sm text-foreground-subtle">{text("rules.enableOnce")}</p>
    </InboxDialog>
  );
}
