import { useMemo, useState, type ReactNode } from "react";
import {
  INBOX_LIMITS,
  type InboxAutoReplyDraft,
  type InboxAutoReplyRule,
  type InboxConversationRef,
} from "@mcode/shared";
import {
  TID_INBOX_RULE_ACCOUNT,
  TID_INBOX_RULE_DAY,
  TID_INBOX_RULE_DIALOG,
  TID_INBOX_RULE_INTERVAL,
  TID_INBOX_RULE_KEYWORDS,
  TID_INBOX_RULE_NAME,
  TID_INBOX_RULE_SAVE,
  TID_INBOX_RULE_SCHEDULE,
  TID_INBOX_RULE_SCOPE,
  TID_INBOX_RULE_TEXT,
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
import { Textarea } from "@/components/ui/textarea.js";
import { cn } from "@/components/lib/utils.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { InboxAccountSelect } from "./InboxAccountSelect.js";
import { InboxConversationPicker } from "./InboxConversationPicker.js";
import { InboxDialog } from "./InboxDialog.js";
import { useInboxPage } from "./inboxContext.js";
import { useConversationTitle, useInboxText } from "./inboxText.js";
import { useRuleText, useWeekdayName, WEEK } from "./ruleText.js";

const DEFAULT_INTERVAL_HOURS = 12;
const INTERVALS: readonly number[] = [1, 4, 12, 24, 72, 168];
const MAX_NAME_CHARS = 50;
const FIELD_CLASS =
  "rounded-lg border-input-border bg-input px-3 hover:border-input-border-hover focus-visible:border-input-border-focused focus-visible:bg-input-focused focus-visible:ring-0 compact-web:text-mobile-input-safe";

/** 默认是下班后到第二天上班前，最常见的用法。 */
const DEFAULT_WEEKLY = { days: [1, 2, 3, 4, 5], from: "18:30", to: "09:00" };

export function InboxRuleDialog({
  rule,
  onClose,
  onSave,
}: {
  rule: InboxAutoReplyRule | null;
  onClose: () => void;
  onSave: (rule: InboxAutoReplyDraft) => Promise<boolean>;
}) {
  const { intl } = useMcodeIntl();
  const text = useInboxText();
  const titleOf = useConversationTitle();
  const ruleText = useRuleText();
  const dayName = useWeekdayName();
  const { overview } = useInboxPage();
  const accounts = overview.accounts.filter(
    (account) => account.canSend || account.accountId === rule?.accountId,
  );
  const [name, setName] = useState(rule?.name ?? "");
  const [accountId, setAccountId] = useState(rule?.accountId ?? accounts[0]?.accountId ?? null);
  const [scopeKind, setScopeKind] = useState(rule?.scope.kind ?? "conversations");
  const [picked, setPicked] = useState<ReadonlyMap<string, string>>(() =>
    initialPicked(rule, titleOf),
  );
  const [scheduleKind, setScheduleKind] = useState(rule?.schedule.kind ?? "weekly");
  const [weekly, setWeekly] = useState(
    rule?.schedule.kind === "weekly" ? rule.schedule : DEFAULT_WEEKLY,
  );
  const [keywords, setKeywords] = useState(rule?.keywords.join(text("rules.separator")) ?? "");
  const [replyText, setReplyText] = useState(rule?.text ?? "");
  const [intervalHours, setIntervalHours] = useState(rule?.intervalHours ?? DEFAULT_INTERVAL_HOURS);
  const [saving, setSaving] = useState(false);
  const pickedIds = useMemo(() => new Set(picked.keys()), [picked]);
  // 旧规则的间隔可能不在常用的几项里。
  const intervals = INTERVALS.includes(intervalHours)
    ? INTERVALS
    : [...INTERVALS, intervalHours].sort((a, b) => a - b);

  const keywordList = [
    ...new Set(
      keywords
        .split(/[,，、;；\n]/u)
        .map((word) => word.trim())
        .filter(Boolean),
    ),
  ];
  const tooManyKeywords = keywordList.length > INBOX_LIMITS.maxKeywords;
  const sameTime = scheduleKind === "weekly" && weekly.from === weekly.to;
  /** 从上到下第一个还没填好的。弹窗长，它自己可能在看不见的地方。 */
  const problem = (() => {
    if (!name.trim()) return text("rules.missing.name");
    if (!replyText.trim()) return text("rules.missing.text");
    if (scopeKind === "conversations" && picked.size === 0) return text("conversations.pickNone");
    if (scheduleKind === "weekly") {
      if (weekly.days.length === 0) return text("rules.missing.days");
      if (!weekly.from || !weekly.to) return text("rules.missing.time");
      if (sameTime) return text("rules.sameTime");
    }
    if (tooManyKeywords) return text("rules.tooManyKeywords", { max: INBOX_LIMITS.maxKeywords });
    return null;
  })();

  const save = async () => {
    if (problem !== null || !accountId || saving) return;
    setSaving(true);
    const saved = await onSave({
      name: name.trim(),
      accountId,
      scope:
        scopeKind === "all-direct"
          ? { kind: "all-direct" }
          : { kind: "conversations", conversationIds: [...picked.keys()] },
      schedule:
        scheduleKind === "always"
          ? { kind: "always" }
          : {
              kind: "weekly",
              days: weekly.days,
              from: weekly.from,
              to: weekly.to,
              timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            },
      keywords: keywordList,
      text: replyText.trim(),
      intervalHours,
    });
    if (saved) onClose();
    else setSaving(false);
  };
  const toggleConversation = (conversation: InboxConversationRef) =>
    setPicked((previous) => {
      const next = new Map(previous);
      if (!next.delete(conversation.id)) next.set(conversation.id, titleOf(conversation));
      return next;
    });
  const toggleDay = (day: number) =>
    setWeekly((previous) => ({
      ...previous,
      days: previous.days.includes(day)
        ? previous.days.filter((value) => value !== day)
        : [...previous.days, day],
    }));

  return (
    <InboxDialog
      open
      onClose={onClose}
      title={text(rule ? "rules.editTitle" : "rules.create")}
      description={text(rule?.enabled ? "rules.editEnabledDescription" : "rules.createDescription")}
      testId={TID_INBOX_RULE_DIALOG}
      footer={
        <>
          <p className="mr-auto min-w-0 text-ui-sm text-foreground-subtle" role="status">
            {problem}
          </p>
          <Button type="button" variant="outline" size="lg" onClick={onClose}>
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
          <Button
            type="button"
            size="lg"
            disabled={problem !== null || !accountId || saving}
            data-testid={TID_INBOX_RULE_SAVE}
            onClick={() => void save()}
          >
            {intl.formatMessage({ id: "common.save" })}
          </Button>
        </>
      }
    >
      <Field label={text("rules.name")}>
        <Input
          size="lg"
          className={FIELD_CLASS}
          value={name}
          maxLength={MAX_NAME_CHARS}
          placeholder={text("rules.nameHint")}
          aria-label={text("rules.name")}
          data-testid={TID_INBOX_RULE_NAME}
          onChange={(event) => setName(event.target.value)}
        />
      </Field>
      <Field label={text("rules.text")}>
        <Textarea
          className={cn(FIELD_CLASS, "min-h-20")}
          value={replyText}
          maxLength={INBOX_LIMITS.maxAutoReplyChars}
          placeholder={text("rules.textHint")}
          aria-label={text("rules.text")}
          data-testid={TID_INBOX_RULE_TEXT}
          onChange={(event) => setReplyText(event.target.value)}
        />
      </Field>
      {accounts.length > 1 ? (
        <Field label={text("rules.fact.account")}>
          <InboxAccountSelect
            allowAny={false}
            accounts={accounts}
            className="w-full min-w-0"
            value={accountId}
            testId={TID_INBOX_RULE_ACCOUNT}
            onChange={(next) => {
              setAccountId(next);
              // 会话属于账号，换账号后原来选的用不了。
              setPicked(new Map());
            }}
          />
        </Field>
      ) : null}
      <Field label={text("rules.fact.scope")}>
        <Choices
          testIdBase={TID_INBOX_RULE_SCOPE}
          label={text("rules.fact.scope")}
          value={scopeKind}
          options={[
            ["conversations", text("rules.scope.pick")],
            ["all-direct", text("rules.scope.all")],
          ]}
          onChange={setScopeKind}
        />
        {scopeKind === "conversations" ? (
          <>
            <InboxConversationPicker
              accountId={accountId}
              selected={pickedIds}
              onToggle={toggleConversation}
            />
            <Hint>
              {picked.size > 0
                ? text("rules.picked", {
                    names: [...picked.values()].filter(Boolean).join(text("rules.separator")),
                    count: picked.size,
                  })
                : text("rules.scope.groupHint")}
            </Hint>
          </>
        ) : null}
      </Field>
      <Field label={text("rules.fact.schedule")}>
        <Choices
          testIdBase={TID_INBOX_RULE_SCHEDULE}
          label={text("rules.fact.schedule")}
          value={scheduleKind}
          options={[
            ["weekly", text("rules.schedule.pick")],
            ["always", text("rules.schedule.always")],
          ]}
          onChange={setScheduleKind}
        />
        {scheduleKind === "weekly" ? (
          <>
            <div className="flex flex-wrap gap-1" role="group" aria-label={text("rules.days")}>
              {WEEK.map((day) => (
                <Button
                  key={day}
                  type="button"
                  variant="outline"
                  size="lg"
                  aria-pressed={weekly.days.includes(day)}
                  data-testid={testId(TID_INBOX_RULE_DAY, String(day))}
                  className={cn(
                    "min-w-11",
                    weekly.days.includes(day)
                      ? "bg-selected text-foreground hover:bg-selected"
                      : "text-foreground-subtle",
                  )}
                  onClick={() => toggleDay(day)}
                >
                  {dayName(day)}
                </Button>
              ))}
            </div>
            <div className="flex items-center gap-2 text-ui-base text-foreground-subtle">
              <TimeInput
                label={text("rules.from")}
                value={weekly.from}
                onChange={(from) => setWeekly((previous) => ({ ...previous, from }))}
              />
              –
              <TimeInput
                label={text("rules.to")}
                value={weekly.to}
                onChange={(to) => setWeekly((previous) => ({ ...previous, to }))}
              />
              {!sameTime && weekly.from && weekly.to && weekly.to < weekly.from ? (
                <span className="text-ui-sm">{text("rules.nextDay")}</span>
              ) : null}
            </div>
            {sameTime ? <Hint danger>{text("rules.sameTime")}</Hint> : null}
          </>
        ) : null}
      </Field>
      <Field label={text("rules.fact.keywords")}>
        <Input
          size="lg"
          className={FIELD_CLASS}
          value={keywords}
          placeholder={text("rules.keywordsHint")}
          aria-label={text("rules.fact.keywords")}
          data-testid={TID_INBOX_RULE_KEYWORDS}
          onChange={(event) => setKeywords(event.target.value)}
        />
        {tooManyKeywords ? (
          <Hint danger>{text("rules.tooManyKeywords", { max: INBOX_LIMITS.maxKeywords })}</Hint>
        ) : null}
      </Field>
      <Field label={text("rules.fact.interval")}>
        <Select
          value={String(intervalHours)}
          onValueChange={(value) => setIntervalHours(Number(value))}
        >
          <SelectTrigger
            size="lg"
            className="w-full min-w-0"
            aria-label={text("rules.fact.interval")}
            data-testid={TID_INBOX_RULE_INTERVAL}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper">
            {intervals.map((hours) => (
              <SelectItem key={hours} value={String(hours)}>
                {ruleText.interval(hours)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
    </InboxDialog>
  );
}

function initialPicked(
  rule: InboxAutoReplyRule | null,
  titleOf: ReturnType<typeof useConversationTitle>,
): ReadonlyMap<string, string> {
  if (rule?.scope.kind !== "conversations") return new Map();
  const names = new Map((rule.conversations ?? []).map((item) => [item.id, titleOf(item)]));
  return new Map(rule.scope.conversationIds.map((id) => [id, names.get(id) ?? ""]));
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-ui-sm font-medium text-foreground">{label}</span>
      {children}
    </div>
  );
}

function Hint({ children, danger = false }: { children: ReactNode; danger?: boolean }) {
  return (
    <span
      className={cn(
        "text-ui-sm [overflow-wrap:anywhere]",
        danger ? "text-destructive" : "text-foreground-subtle",
      )}
      role={danger ? "alert" : undefined}
    >
      {children}
    </span>
  );
}

function Choices<Value extends string>({
  value,
  options,
  label,
  testIdBase,
  onChange,
}: {
  value: Value;
  options: ReadonlyArray<readonly [Value, string]>;
  label: string;
  testIdBase: string;
  onChange: (value: Value) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1" role="group" aria-label={label}>
      {options.map(([option, optionLabel]) => (
        <Button
          key={option}
          type="button"
          variant="ghost"
          size="lg"
          aria-pressed={option === value}
          data-testid={testId(testIdBase, option)}
          className={cn(
            option === value
              ? "bg-selected text-foreground hover:bg-selected"
              : "text-foreground-subtle",
          )}
          onClick={() => onChange(option)}
        >
          {optionLabel}
        </Button>
      ))}
    </div>
  );
}

function TimeInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <Input
      type="time"
      size="lg"
      className={cn(FIELD_CLASS, "w-32")}
      value={value}
      aria-label={label}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}
