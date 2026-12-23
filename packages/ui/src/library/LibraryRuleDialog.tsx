import { useEffect, useRef, useState } from "react";
import { LIBRARY_LIMITS, type LibraryOverview } from "@mcode/shared";
import {
  TID_LIBRARY_RULE_DIALOG,
  TID_LIBRARY_RULE_SAVE,
  TID_LIBRARY_RULE_TEXT,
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
import { Textarea } from "@/components/ui/textarea.js";
import { toast } from "@/components/ui/toast.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { isComposingKey, LIBRARY_TEXTAREA_CLASS } from "./LibraryEditableField.js";
import { useLibraryErrorToast } from "./libraryErrors.js";
import { useLibraryServices } from "./useLibraryServices.js";

export interface LibraryRuleDraft {
  /** null 表示新增。 */
  ruleId: string | null;
  text: string;
}

export function LibraryRuleDialog({
  draft,
  onClose,
  onSaved,
}: {
  draft: LibraryRuleDraft | null;
  onClose: () => void;
  onSaved: (overview: LibraryOverview) => void;
}) {
  const { intl } = useMcodeIntl();
  const { library } = useLibraryServices();
  const showError = useLibraryErrorToast();
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  // 关闭动画期间 draft 已经是 null，标题沿用上一次的，避免闪一下。
  const shown = useRef(draft);
  if (draft) shown.current = draft;
  useEffect(() => {
    if (draft) setText(draft.text);
  }, [draft]);

  const save = async () => {
    if (!library || !draft || saving || !text.trim()) return;
    setSaving(true);
    try {
      onSaved(await library.editRule({ kind: "save", ruleId: draft.ruleId, text: text.trim() }));
      toast(intl.formatMessage({ id: "library.rule.saved" }), { variant: "success" });
      onClose();
    } catch (error) {
      showError("rule", error);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={draft !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid={TID_LIBRARY_RULE_DIALOG}>
        <DialogHeader>
          <DialogTitle>
            {intl.formatMessage({
              id: shown.current?.ruleId ? "library.rule.editTitle" : "library.rule.addTitle",
            })}
          </DialogTitle>
          <DialogDescription>
            {intl.formatMessage({ id: "library.rule.dialogDescription" })}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1">
          <Textarea
            rows={4}
            value={text}
            disabled={saving}
            maxLength={LIBRARY_LIMITS.maxRuleChars}
            placeholder={intl.formatMessage({ id: "library.rule.example" })}
            aria-label={intl.formatMessage({ id: "library.rule.text" })}
            data-testid={TID_LIBRARY_RULE_TEXT}
            className={LIBRARY_TEXTAREA_CLASS}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
              if (!isComposingKey(event)) void save();
            }}
          />
          <span className="self-end text-ui-sm tabular-nums text-foreground-subtlest">
            {text.length}/{LIBRARY_LIMITS.maxRuleChars}
          </span>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
            {intl.formatMessage({ id: "common.cancel" })}
          </Button>
          <Button
            type="button"
            disabled={saving || !text.trim()}
            data-testid={TID_LIBRARY_RULE_SAVE}
            onClick={() => void save()}
          >
            {intl.formatMessage({ id: "common.save" })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
