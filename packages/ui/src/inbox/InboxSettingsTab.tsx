import { useEffect, useState, type ReactNode } from "react";
import type { IInboxSettingsService } from "@mcode/services";
import { INBOX_LIMITS, type InboxSettings } from "@mcode/shared";
import {
  TID_INBOX_SETTING,
  TID_INBOX_SETTING_LIMIT,
  TID_INBOX_SETTING_MODEL,
  TID_INBOX_SETTING_RETENTION,
  testId,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select.js";
import { Switch } from "@/components/ui/switch.js";
import { openConnectionsSettings } from "@/connectors/index.js";
import { useLibraryComposerAvailability, useLibraryModelChoices } from "@/library/index.js";
import { requestSettingsSection } from "@/lib/settingsNavigation.js";
import { SettingsGroupCard, SettingsRow } from "@/settings/SettingsPageParts.js";
import { useConfirmDialog } from "@/hooks/useConfirmDialog.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { InboxAccounts } from "./InboxAccounts.js";
import { useInboxErrorToast } from "./inboxErrors.js";
import { useInboxFormats } from "./inboxFormat.js";
import { useInboxPage } from "./inboxContext.js";
import { InboxSectionPage } from "./InboxSectionPage.js";
import { useInboxText } from "./inboxText.js";

const RETENTION_DAYS: ReadonlyArray<InboxSettings["retentionDays"]> = [7, 30, 90];

/** 收取情况和收件箱自己的设置。改了马上生效；选模型在弹窗里，因为要先看清会发什么。 */
export function InboxSettingsTab({ service }: { service: IInboxSettingsService }) {
  const { intl } = useMcodeIntl();
  const text = useInboxText();
  const formats = useInboxFormats();
  const { overview, acceptOverview, hasModel, isDesktop, chooseModel } = useInboxPage();
  const showError = useInboxErrorToast();
  const requestConfirmation = useConfirmDialog();
  const library = useLibraryComposerAvailability();
  const choices = useLibraryModelChoices(hasModel);
  const [saving, setSaving] = useState(false);
  const { settings } = overview;
  const model = settings.model ? choices.describe(settings.model) : null;

  const save = async (change: Partial<InboxSettings>) => {
    setSaving(true);
    try {
      acceptOverview(await service.saveSettings(change));
    } catch (error) {
      showError("settings", error);
    } finally {
      setSaving(false);
    }
  };
  const changeRetention = async (days: InboxSettings["retentionDays"]) => {
    // 改短会马上删掉更早的，删了找不回来。
    if (
      days < settings.retentionDays &&
      !(await requestConfirmation({
        title: text("settings.retentionTitle", { days }),
        description: text("settings.retentionConfirm", { days }),
        confirmLabel: text("settings.retentionAction"),
        cancelLabel: intl.formatMessage({ id: "common.cancel" }),
        confirmVariant: "destructive",
      }))
    ) {
      return;
    }
    await save({ retentionDays: days });
  };
  const toggle = (
    key: "autoDraft" | "useLibrary" | "dailyDigest" | "agentChats",
    description: ReactNode,
    disabled = false,
  ) => (
    <SettingsRow
      label={text(`settings.${key}`)}
      description={description}
      control={
        <Switch
          checked={settings[key]}
          disabled={saving || (disabled && !settings[key])}
          aria-label={text(`settings.${key}`)}
          data-testid={testId(TID_INBOX_SETTING, key)}
          onCheckedChange={(checked) => void save({ [key]: checked })}
        />
      }
    />
  );

  const supportsAgents = overview.accounts.some((account) => account.agents);
  return (
    <InboxSectionPage description={text("settings.description")}>
      <Section
        title={text("receiving.title")}
        action={
          <Button type="button" variant="outline" size="lg" onClick={openConnectionsSettings}>
            {text("receiving.manage")}
          </Button>
        }
      >
        <InboxAccounts />
      </Section>
      <Section title={text("settings.ai")}>
        <SettingsGroupCard>
          <SettingsRow
            label={text("model.label")}
            description={
              model
                ? model.missing
                  ? text("model.missing")
                  : model.label
                : text("settings.noModel")
            }
            control={
              <Button
                type="button"
                variant="outline"
                size="lg"
                data-testid={TID_INBOX_SETTING_MODEL}
                onClick={chooseModel}
              >
                {text(model ? "settings.changeModel" : "list.chooseModel")}
              </Button>
            }
          />
          {toggle("autoDraft", text("settings.autoDraftHint"), !hasModel)}
          {toggle(
            "useLibrary",
            <>
              {text("settings.useLibraryHint")}
              {/* 现在查不了也能先打开，所以发给谁始终要写明。 */}
              {library.state === "ready" ? null : (
                <span className="block">{text("settings.useLibraryNotReady")}</span>
              )}
            </>,
            !hasModel,
          )}
          {toggle("dailyDigest", text("settings.dailyDigestHint"), !hasModel)}
          <SettingsRow
            label={text("settings.limit")}
            description={text("settings.limitHint", {
              used: formats.count(overview.requestsToday),
            })}
            control={
              <LimitInput
                value={settings.dailyRequestLimit}
                disabled={saving}
                onSave={(dailyRequestLimit) => void save({ dailyRequestLimit })}
              />
            }
          />
        </SettingsGroupCard>
      </Section>
      <Section title={text("settings.other")}>
        <SettingsGroupCard>
          <SettingsRow
            label={text("settings.retention")}
            description={text("settings.retentionHint")}
            control={
              <Select
                value={String(settings.retentionDays)}
                disabled={saving}
                onValueChange={(value) => {
                  const days = RETENTION_DAYS.find((option) => String(option) === value);
                  if (days) void changeRetention(days);
                }}
              >
                <SelectTrigger
                  size="lg"
                  className="w-32 min-w-0"
                  aria-label={text("settings.retention")}
                  data-testid={TID_INBOX_SETTING_RETENTION}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper" align="end">
                  {RETENTION_DAYS.map((days) => (
                    <SelectItem key={days} value={String(days)}>
                      {text("settings.days", { count: days })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            }
          />
          {isDesktop ? (
            <SettingsRow
              label={text("settings.notification")}
              description={text("settings.notificationHint")}
              control={
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  onClick={() => requestSettingsSection("general")}
                >
                  {text("settings.openNotification")}
                </Button>
              }
            />
          ) : null}
          {supportsAgents || settings.agentChats
            ? toggle("agentChats", text("settings.agentChatsHint"))
            : null}
        </SettingsGroupCard>
      </Section>
    </InboxSectionPage>
  );
}

function Section({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <h2 className="text-ui-base font-semibold text-foreground">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** 离开输入框或按回车才保存；超出范围的改成最近的边界。 */
function LimitInput({
  value,
  disabled,
  onSave,
}: {
  value: number;
  disabled: boolean;
  onSave: (value: number) => void;
}) {
  const text = useInboxText();
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  const commit = () => {
    const parsed = Number.parseInt(draft, 10);
    const next = Number.isNaN(parsed)
      ? value
      : Math.min(INBOX_LIMITS.maxDailyRequests, Math.max(INBOX_LIMITS.minDailyRequests, parsed));
    setDraft(String(next));
    if (next !== value) onSave(next);
  };
  return (
    <Input
      size="lg"
      inputMode="numeric"
      className="w-24 text-right tabular-nums"
      value={draft}
      disabled={disabled}
      aria-label={text("settings.limit")}
      data-testid={TID_INBOX_SETTING_LIMIT}
      onChange={(event) => setDraft(event.target.value.replace(/\D/gu, ""))}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
      }}
    />
  );
}
