import { useState } from "react";
import { LIBRARY_LIMITS, parseLibraryDate, type LibraryPoint } from "@mcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Textarea } from "@/components/ui/textarea.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { isComposingKey, LIBRARY_TEXTAREA_CLASS } from "./LibraryEditableField.js";
import { LibraryNotice } from "./LibraryParts.js";

export interface LibraryPointDraft {
  text: string;
  date: string | null;
  department: string | null;
}

/** 正在填的内容，还没有校验。 */
export interface LibraryPointForm {
  text: string;
  date: string;
  department: string;
}

export function pointForm(point: LibraryPoint | null): LibraryPointForm {
  return {
    text: point?.text ?? "",
    date: point?.date?.text ?? "",
    department: point?.department ?? "",
  };
}

/** 填的内容由列表保管：重新整理会让要点换位置、换编号，编辑器跟着重建时不能丢字。 */
export function LibraryPointEditor({
  form,
  notice = null,
  onChange,
  onSave,
  onCancel,
}: {
  form: LibraryPointForm;
  notice?: string | null;
  onChange: (form: LibraryPointForm) => void;
  onSave: (draft: LibraryPointDraft) => Promise<boolean>;
  onCancel: () => void;
}) {
  const { intl } = useMcodeIntl();
  const { text, date, department } = form;
  const [saving, setSaving] = useState(false);
  const message = (id: string) => intl.formatMessage({ id: `library.${id}` });
  const invalidDate = date.trim() !== "" && !parseLibraryDate(date);

  const submit = async () => {
    if (saving || !text.trim() || invalidDate) return;
    setSaving(true);
    const saved = await onSave({
      text: text.trim(),
      date: date.trim() || null,
      department: department.trim() || null,
    });
    if (!saved) setSaving(false);
  };

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || isComposingKey(event)) return;
        event.stopPropagation();
        onCancel();
      }}
    >
      {notice ? (
        <LibraryNotice tone="warning" role="status">
          {notice}
        </LibraryNotice>
      ) : null}
      <Textarea
        autoFocus
        rows={3}
        value={text}
        disabled={saving}
        maxLength={LIBRARY_LIMITS.maxPointChars}
        placeholder={message("point.placeholder")}
        aria-label={message("point.text")}
        className={LIBRARY_TEXTAREA_CLASS}
        onChange={(event) => onChange({ ...form, text: event.target.value })}
      />
      <div className="flex flex-wrap gap-2">
        <Input
          size="lg"
          className="min-w-32 flex-1 compact-web:text-mobile-input-safe"
          value={date}
          disabled={saving}
          placeholder={message("point.datePlaceholder")}
          aria-label={message("field.date")}
          aria-invalid={invalidDate}
          onChange={(event) => onChange({ ...form, date: event.target.value })}
        />
        <Input
          size="lg"
          className="min-w-32 flex-1 compact-web:text-mobile-input-safe"
          value={department}
          disabled={saving}
          maxLength={LIBRARY_LIMITS.maxTitleChars}
          placeholder={message("point.departmentPlaceholder")}
          aria-label={message("field.department")}
          onChange={(event) => onChange({ ...form, department: event.target.value })}
        />
      </div>
      {invalidDate ? (
        <span role="alert" className="text-ui-sm text-destructive">
          {message("field.dateInvalid")}
        </span>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" disabled={saving || !text.trim() || invalidDate}>
          {intl.formatMessage({ id: "common.save" })}
        </Button>
        <Button type="button" variant="ghost" disabled={saving} onClick={onCancel}>
          {intl.formatMessage({ id: "common.cancel" })}
        </Button>
      </div>
    </form>
  );
}
