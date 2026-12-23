import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { PencilIcon } from "lucide-react";
import { TID_LIBRARY_FIELD, testId } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { Input } from "@/components/ui/input.js";
import { Textarea } from "@/components/ui/textarea.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { PanelIconButton } from "@/panel-kit/index.js";

export const LIBRARY_TEXTAREA_CLASS =
  "rounded-lg border-input-border bg-input px-3 hover:border-input-border-hover focus-visible:border-input-border-focused focus-visible:bg-input-focused focus-visible:ring-0 compact-web:text-mobile-input-safe";

/** 输入法组合期间按 Enter 或 Esc 是在操作候选词，不能当作提交或取消。 */
export function isComposingKey(event: KeyboardEvent): boolean {
  return event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
}

export interface LibraryFieldInput {
  value: string;
  placeholder?: string;
  hint?: string;
  maxLength?: number;
  multiline?: boolean;
  /** 已有的取值，便于沿用同一种写法。 */
  suggestions?: readonly string[];
  /** 返回说明文字表示不能保存。 */
  validate?: (value: string) => string | null;
}

function LibraryFieldRow({
  name,
  label,
  children,
}: {
  name: string;
  label: string | null;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start gap-2" data-testid={testId(TID_LIBRARY_FIELD, name)}>
      {label === null ? null : (
        <span className="w-20 shrink-0 text-ui-sm leading-7 text-foreground-subtle">{label}</span>
      )}
      {children}
    </div>
  );
}

function LibraryFieldContent({ children }: { children: ReactNode }) {
  return <div className="min-w-0 flex-1 break-words leading-7">{children}</div>;
}

/** 由来源决定、不能在这里修改的一行。 */
export function LibraryReadOnlyField({
  name,
  label,
  children,
}: {
  name: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <LibraryFieldRow name={name} label={label}>
      <LibraryFieldContent>{children}</LibraryFieldContent>
    </LibraryFieldRow>
  );
}

/** 平时显示内容，点铅笔后在原处编辑。保存失败时留在编辑状态，输入不丢。 */
export function LibraryEditableField({
  name,
  label,
  hideLabel = false,
  edited = false,
  input,
  onSave,
  children,
}: {
  name: string;
  label: string;
  hideLabel?: boolean;
  /** 用户改过的字段在重新整理时保留，需要让用户看得出来。 */
  edited?: boolean;
  input: LibraryFieldInput;
  onSave: (value: string) => Promise<boolean>;
  children: ReactNode;
}) {
  const { intl } = useMcodeIntl();
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);

  useEffect(() => {
    if (editing || !restoreFocus.current) return;
    restoreFocus.current = false;
    editButton.current?.focus();
  }, [editing]);

  const close = () => {
    restoreFocus.current = true;
    setEditing(false);
  };

  return (
    <LibraryFieldRow name={name} label={hideLabel ? null : label}>
      {editing ? (
        <FieldEditor
          label={label}
          input={input}
          onCancel={close}
          onSave={async (value) => {
            const saved = await onSave(value);
            if (saved) close();
            return saved;
          }}
        />
      ) : (
        <>
          <LibraryFieldContent>{children}</LibraryFieldContent>
          {edited ? (
            <span className="shrink-0 text-ui-sm leading-7 text-foreground-subtlest">
              {intl.formatMessage({ id: "library.field.edited" })}
            </span>
          ) : null}
          <PanelIconButton
            ref={editButton}
            label={intl.formatMessage({ id: "library.field.edit" }, { field: label })}
            icon={PencilIcon}
            iconClassName="size-3.5"
            onClick={() => setEditing(true)}
          />
        </>
      )}
    </LibraryFieldRow>
  );
}

function FieldEditor({
  label,
  input,
  onSave,
  onCancel,
}: {
  label: string;
  input: LibraryFieldInput;
  onSave: (value: string) => Promise<boolean>;
  onCancel: () => void;
}) {
  const { intl } = useMcodeIntl();
  const listId = useId();
  const hintId = useId();
  // 编辑期间后台可能已经整理出新内容，有没有改动要和打开时的内容比。
  const [initial] = useState(input.value);
  const [value, setValue] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const note = problem ?? input.hint;

  const submit = async () => {
    if (saving) return;
    const next = value.trim();
    if (next === initial.trim()) {
      onCancel();
      return;
    }
    const invalid = input.validate?.(next) ?? null;
    setProblem(invalid);
    if (invalid) return;
    setSaving(true);
    if (!(await onSave(next))) setSaving(false);
  };

  const shared = {
    value,
    autoFocus: true,
    disabled: saving,
    placeholder: input.placeholder,
    maxLength: input.maxLength,
    "aria-label": label,
    "aria-invalid": problem !== null,
    "aria-describedby": note ? hintId : undefined,
    onKeyDown: (event: KeyboardEvent) => {
      if (isComposingKey(event)) return;
      if (event.key === "Escape") {
        event.stopPropagation();
        onCancel();
      } else if (event.key === "Enter" && (!input.multiline || event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        void submit();
      }
    },
  };

  return (
    <div className="flex min-w-0 flex-1 flex-col gap-2">
      {input.multiline ? (
        <Textarea
          {...shared}
          rows={4}
          className={LIBRARY_TEXTAREA_CLASS}
          onChange={(event) => setValue(event.target.value)}
        />
      ) : (
        <Input
          {...shared}
          size="lg"
          className="compact-web:text-mobile-input-safe"
          list={input.suggestions?.length ? listId : undefined}
          onChange={(event) => setValue(event.target.value)}
        />
      )}
      {input.suggestions?.length ? (
        <datalist id={listId}>
          {input.suggestions.map((suggestion) => (
            <option key={suggestion} value={suggestion} />
          ))}
        </datalist>
      ) : null}
      {note ? (
        <span
          id={hintId}
          role={problem ? "alert" : undefined}
          className={problem ? "text-ui-sm text-destructive" : "text-ui-sm text-foreground-subtle"}
        >
          {note}
        </span>
      ) : null}
      <div className="flex gap-2">
        <Button type="button" disabled={saving} onClick={() => void submit()}>
          {intl.formatMessage({ id: "common.save" })}
        </Button>
        <Button type="button" variant="ghost" disabled={saving} onClick={onCancel}>
          {intl.formatMessage({ id: "common.cancel" })}
        </Button>
      </div>
    </div>
  );
}
