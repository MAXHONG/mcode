import { useEffect, useRef, useState } from "react";
import type { IInboxSettingsService } from "@mcode/services";
import type { InboxModelRef } from "@mcode/shared";
import {
  TID_INBOX_MODEL_CLEAR,
  TID_INBOX_MODEL_DIALOG,
  TID_INBOX_MODEL_SAVE,
  TID_INBOX_MODEL_SELECT,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useLibraryModelChoices } from "@/library/index.js";
import { parseModelPickerValue } from "@/lib/mcodeSessionProjection.js";
import { setPendingSettingsSectionIntent } from "@/lib/settingsNavigation.js";
import { ModelConfigSelect } from "@/ModelConfigSelect.js";
import { useOptionalTabStore } from "@/store/TabStoreProvider.js";
import { InboxDialog } from "./InboxDialog.js";
import { useInboxErrorToast } from "./inboxErrors.js";
import { useInboxPage } from "./inboxContext.js";
import { useInboxText } from "./inboxText.js";

const NEVER_LOCKED = () => false;
const TRIGGER_CLASS =
  "h-8 w-full min-w-0 justify-between rounded-lg border border-input-border bg-input px-3 text-foreground hover:border-input-border-hover hover:bg-input focus-visible:border-input-border-focused focus-visible:bg-input-focused";

/** 选中模型就是允许把消息发给它，因此写明会发什么，按确定才生效。 */
export function InboxModelDialog({
  service,
  open,
  onClose,
}: {
  service: IInboxSettingsService;
  open: boolean;
  onClose: () => void;
}) {
  const { intl } = useMcodeIntl();
  const text = useInboxText();
  const { overview, acceptOverview } = useInboxPage();
  const choices = useLibraryModelChoices(open);
  const showError = useInboxErrorToast();
  const openSettingsTab = useOptionalTabStore((state) => state.openSettingsTab);
  const saved = overview.settings.model;
  const [model, setModel] = useState<InboxModelRef | null>(saved);
  const [saving, setSaving] = useState(false);

  // 弹窗打开期间概况会随广播刷新，只在打开时取一次初值，避免冲掉还没保存的选择。
  const savedRef = useRef(saved);
  savedRef.current = saved;
  useEffect(() => {
    if (open) setModel(savedRef.current);
  }, [open]);

  const save = async (next: InboxModelRef | null) => {
    if (saving) return;
    setSaving(true);
    try {
      acceptOverview(await service.saveSettings({ model: next }));
      onClose();
    } catch (error) {
      showError("settings", error);
    } finally {
      setSaving(false);
    }
  };
  const manageModels = () => {
    onClose();
    setPendingSettingsSectionIntent("modelProvider");
    openSettingsTab();
  };

  const chosen = model ? choices.describe(model) : null;
  const label = text("model.label");
  const problem =
    choices.status === "failed"
      ? { message: text("model.loadFailed"), action: "common.retry", run: choices.reload }
      : choices.status === "ready" && choices.groups.length === 0
        ? { message: text("model.empty"), action: "inbox.model.add", run: manageModels }
        : null;

  return (
    <InboxDialog
      open={open}
      onClose={onClose}
      title={text("model.title")}
      description={text("model.description")}
      testId={TID_INBOX_MODEL_DIALOG}
      footer={
        <>
          {saved ? (
            <Button
              type="button"
              variant="ghost"
              size="lg"
              className="mr-auto text-foreground-subtle"
              disabled={saving}
              data-testid={TID_INBOX_MODEL_CLEAR}
              onClick={() => void save(null)}
            >
              {text("model.clear")}
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="lg" onClick={onClose}>
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
          <Button
            type="button"
            size="lg"
            disabled={saving || !model || Boolean(chosen?.missing)}
            data-testid={TID_INBOX_MODEL_SAVE}
            onClick={() => void save(model)}
          >
            {text("model.save")}
          </Button>
        </>
      }
    >
      {problem ? (
        <div className="flex flex-col items-start gap-3 rounded-xl bg-surface p-3">
          <p className="text-ui-sm text-foreground">{problem.message}</p>
          <Button type="button" variant="outline" size="lg" onClick={problem.run}>
            {intl.formatMessage({ id: problem.action })}
          </Button>
        </div>
      ) : (
        <div className="flex flex-col gap-1.5">
          <span className="text-ui-sm font-medium text-foreground">{label}</span>
          <ModelConfigSelect
            modelGroups={choices.groups}
            showManageModelsAction
            manageModelsLabel={intl.formatMessage({ id: "chat.toolbar.model.manageModels" })}
            onManageModels={manageModels}
            lockReasonMessage=""
            isItemLocked={NEVER_LOCKED}
            contentSide="bottom"
            contentAlign="start"
            focusSelectorOnClose={null}
            labelVisibilityClassName="inline-flex min-w-0"
            triggerClassName={TRIGGER_CLASS}
            triggerLabelClassName="inline-flex min-w-0 flex-1 truncate text-left"
            normalizedValue={chosen?.value ?? ""}
            triggerLabel={chosen?.label ?? text("model.none")}
            tooltipTitle={label}
            triggerTestId={TID_INBOX_MODEL_SELECT}
            disabled={choices.status === "loading" || saving}
            onValueChange={(value) => {
              const { providerId, modelId } = parseModelPickerValue(value);
              setModel({ providerId, modelId });
            }}
          />
          {chosen?.missing ? (
            <span className="text-ui-sm text-destructive" role="alert">
              {text("model.missing")}
            </span>
          ) : null}
        </div>
      )}
      <div className="flex flex-col gap-1.5 text-ui-sm">
        <span className="font-medium text-foreground">{text("model.sent")}</span>
        <ul className="flex list-disc flex-col gap-1 pl-4 leading-5 text-foreground-subtle">
          {["messages", "names", "attachments", "library", "retention"].map((id) => (
            <li key={id}>{text(`model.sent.${id}`)}</li>
          ))}
        </ul>
      </div>
    </InboxDialog>
  );
}
