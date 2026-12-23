import { useState } from "react";
import { LIBRARY_LIMITS, parseLibraryDate, type LibraryPoint } from "@mcode/shared";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Textarea } from "@/components/ui/textarea.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { isComposingKey, LIBRARY_TEXTAREA_CLASS } from "./LibraryEditableField.js";

export interface LibraryPointDraft {
  text: string;
  date: string | null;
  department: string | null;
}

export function LibraryPointEditor({
  point,
  onSave,
  onCancel,
}: {
  point: LibraryPoint | null;
  onSave: (draft: LibraryPointDraft) => Promise<boolean>;
  onCancel: () => void;
}) {
  const { intl } = useMcodeIntl();
  const [text, setText] = useState(point?.text ?? "");
  const [date, setDate] = useState(point?.date?.text ?? "");
  const [department, setDepartment] = useState(point?.department ?? "");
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
      <Textarea
        autoFocus
        rows={3}
        value={text}
        disabled={saving}
        maxLength={LIBRARY_LIMITS.maxPointChars}
        placeholder={message("point.placeholder")}
        aria-label={message("point.text")}
        className={LIBRARY_TEXTAREA_CLASS}
        onChange={(event) => setText(event.target.value)}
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
          onChange={(event) => setDate(event.target.value)}
        />
        <Input
          size="lg"
          className="min-w-32 flex-1 compact-web:text-mobile-input-safe"
          value={department}
          disabled={saving}
          maxLength={LIBRARY_LIMITS.maxTitleChars}
          placeholder={message("point.departmentPlaceholder")}
          aria-label={message("field.department")}
          onChange={(event) => setDepartment(event.target.value)}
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
