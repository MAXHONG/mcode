import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { LibraryModelRef, LibraryOverview, LibrarySettings } from "@mcode/shared";
import {
  TID_LIBRARY_MODEL_ANSWER,
  TID_LIBRARY_MODEL_CLEAR,
  TID_LIBRARY_MODEL_DIALOG,
  TID_LIBRARY_MODEL_READER,
  TID_LIBRARY_MODEL_SAVE,
} from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { parseModelPickerValue } from "@/lib/mcodeSessionProjection.js";
import { setPendingSettingsSectionIntent } from "@/lib/settingsNavigation.js";
import { ModelConfigSelect } from "@/ModelConfigSelect.js";
import { useOptionalTabStore } from "@/store/TabStoreProvider.js";
import { useLibraryErrorToast } from "./libraryErrors.js";
import { useLibraryModelChoices } from "./useLibraryModelChoices.js";
import { useLibraryServices } from "./useLibraryServices.js";

/** 不在 encodeCustomModelValue 的值域内，不会与真实模型相撞。 */
const SAME_AS_READER = "library:same-as-reader";
const NEVER_LOCKED = () => false;
const TRIGGER_CLASS =
  "h-8 w-full min-w-0 justify-between rounded-lg border border-input-border bg-input px-3 text-foreground hover:border-input-border-hover hover:bg-input focus-visible:border-input-border-focused focus-visible:bg-input-focused";

function toModelRef(value: string): LibraryModelRef {
  const { providerId, modelId } = parseModelPickerValue(value);
  return { providerId, modelId };
}

/** 选中模型就是允许把公司资料发给它，因此先改草稿，按保存才生效。 */
export function LibraryModelDialog({
  open,
  onOpenChange,
  settings,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: LibrarySettings;
  onSaved: (overview: LibraryOverview) => void;
}) {
  const { intl } = useMcodeIntl();
  const { library } = useLibraryServices();
  const choices = useLibraryModelChoices(open);
  const showError = useLibraryErrorToast();
  const openSettingsTab = useOptionalTabStore((state) => state.openSettingsTab);
  const [draft, setDraft] = useState(settings);
  const [saving, setSaving] = useState(false);
  const text = (id: string) => intl.formatMessage({ id: `library.model.${id}` });

  // 弹窗打开期间概况会随广播刷新，只在打开时取一次初值，避免冲掉还没保存的选择。
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  useEffect(() => {
    if (open) setDraft(settingsRef.current);
  }, [open]);

  const sameLabel = text("sameAsReader");
  const sameAsReaderItems = useMemo(
    () => [{ key: SAME_AS_READER, value: SAME_AS_READER, name: sameLabel }],
    [sameLabel],
  );

  const save = async (next: LibrarySettings) => {
    if (!library || saving) return;
    setSaving(true);
    try {
      onSaved(await library.updateSettings(next));
      onOpenChange(false);
    } catch (error) {
      showError("settings", error);
    } finally {
      setSaving(false);
    }
  };

  const manageModels = () => {
    onOpenChange(false);
    setPendingSettingsSectionIntent("modelProvider");
    openSettingsTab();
  };

  const reader = draft.readerModel ? choices.describe(draft.readerModel) : null;
  const answer = draft.answerModel ? choices.describe(draft.answerModel) : null;
  const selectProps = {
    modelGroups: choices.groups,
    showManageModelsAction: true,
    manageModelsLabel: intl.formatMessage({ id: "chat.toolbar.model.manageModels" }),
    onManageModels: manageModels,
    lockReasonMessage: "",
    isItemLocked: NEVER_LOCKED,
    contentSide: "bottom",
    contentAlign: "start",
    focusSelectorOnClose: null,
    labelVisibilityClassName: "inline-flex min-w-0",
    triggerClassName: TRIGGER_CLASS,
    triggerLabelClassName: "inline-flex min-w-0 flex-1 truncate text-left",
  } as const;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid={TID_LIBRARY_MODEL_DIALOG}>
        <DialogHeader>
          <DialogTitle>{text("title")}</DialogTitle>
          <DialogDescription>{text("description")}</DialogDescription>
        </DialogHeader>

        {choices.status === "ready" && choices.groups.length === 0 ? (
          <EmptyChoices message={text("empty")} action={text("addModel")} onAction={manageModels} />
        ) : choices.status === "failed" ? (
          <EmptyChoices
            message={text("loadFailed")}
            action={intl.formatMessage({ id: "common.retry" })}
            onAction={choices.reload}
          />
        ) : (
          <div className="flex flex-col gap-4">
            <ModelField
              label={text("reader")}
              hint={text("readerHint")}
              warning={reader?.missing ? text("missing") : null}
            >
              <ModelConfigSelect
                {...selectProps}
                normalizedValue={reader?.value ?? ""}
                triggerLabel={reader?.label ?? text("notSelected")}
                tooltipTitle={text("reader")}
                triggerTestId={TID_LIBRARY_MODEL_READER}
                disabled={choices.status === "loading" || saving}
                onValueChange={(value) =>
                  setDraft((previous) => ({ ...previous, readerModel: toModelRef(value) }))
                }
              />
            </ModelField>
            <ModelField
              label={text("answer")}
              hint={text("answerHint")}
              warning={answer?.missing ? text("missing") : null}
            >
              <ModelConfigSelect
                {...selectProps}
                leadingItems={sameAsReaderItems}
                normalizedValue={answer?.value ?? SAME_AS_READER}
                triggerLabel={answer?.label ?? sameLabel}
                tooltipTitle={text("answer")}
                triggerTestId={TID_LIBRARY_MODEL_ANSWER}
                disabled={choices.status === "loading" || saving || !draft.readerModel}
                onValueChange={(value) =>
                  setDraft((previous) => ({
                    ...previous,
                    answerModel: value === SAME_AS_READER ? null : toModelRef(value),
                  }))
                }
              />
            </ModelField>
          </div>
        )}

        <DialogFooter className="flex-row flex-wrap items-center justify-end">
          {settings.readerModel ? (
            <Button
              type="button"
              variant="ghost"
              className="mr-auto text-foreground-subtle"
              disabled={saving}
              data-testid={TID_LIBRARY_MODEL_CLEAR}
              onClick={() => void save({ readerModel: null, answerModel: null })}
            >
              {text("clear")}
            </Button>
          ) : null}
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
          <Button
            type="button"
            disabled={saving || !draft.readerModel || Boolean(reader?.missing || answer?.missing)}
            data-testid={TID_LIBRARY_MODEL_SAVE}
            onClick={() => void save(draft)}
          >
            {intl.formatMessage({ id: "common.save" })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ModelField({
  label,
  hint,
  warning,
  children,
}: {
  label: string;
  hint: string;
  warning: string | null;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-ui-sm font-medium text-foreground">{label}</span>
      {children}
      {warning ? (
        <span className="text-ui-sm text-destructive" role="alert">
          {warning}
        </span>
      ) : (
        <span className="text-ui-sm text-foreground-subtle">{hint}</span>
      )}
    </div>
  );
}

function EmptyChoices({
  message,
  action,
  onAction,
}: {
  message: string;
  action: string;
  onAction: () => void;
}) {
  return (
    <div className="flex flex-col items-start gap-3 rounded-xl bg-surface p-3">
      <p className="text-ui-sm text-foreground-subtle">{message}</p>
      <Button type="button" variant="outline" onClick={onAction}>
        {action}
      </Button>
    </div>
  );
}
