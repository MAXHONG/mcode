import { useEffect, useRef } from "react";
import { ArrowUpIcon } from "lucide-react";
import { LIBRARY_LIMITS } from "@mcode/shared";
import { TID_LIBRARY_QUESTION, TID_LIBRARY_QUESTION_SEND } from "@mcode/shared/test-ids";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import { Spinner } from "@/components/ui/spinner.js";
import { Textarea } from "@/components/ui/textarea.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { isComposingKey } from "./LibraryEditableField.js";

/** 提问框。草稿由父组件按对话保存，发送成功才清空。 */
export function LibraryQuestionInput({
  value,
  disabled,
  sending,
  focusKey,
  onChange,
  onSend,
}: {
  value: string;
  /** 正在回答，或还不能提问。 */
  disabled: boolean;
  sending: boolean;
  /** 变化时把焦点放进输入框，例如点了“新提问”。 */
  focusKey: number;
  onChange: (value: string) => void;
  onSend: () => void;
}) {
  const { intl } = useMcodeIntl();
  const textarea = useRef<HTMLTextAreaElement>(null);
  const canSend = !disabled && !sending && value.trim().length > 0;
  const sendLabel = intl.formatMessage({ id: "library.question.send" });

  useEffect(() => {
    if (focusKey > 0) textarea.current?.focus();
  }, [focusKey]);

  return (
    <div className="flex items-end gap-2 rounded-xl border border-input-border bg-input p-2 transition-colors focus-within:border-input-border-focused focus-within:bg-input-focused hover:border-input-border-hover">
      <Textarea
        ref={textarea}
        rows={1}
        value={value}
        // 禁用会让输入框丢掉焦点，发送完就没法接着打字。
        readOnly={sending}
        aria-busy={sending}
        maxLength={LIBRARY_LIMITS.maxQuestionChars}
        placeholder={intl.formatMessage({ id: "library.question.placeholder" })}
        aria-label={intl.formatMessage({ id: "library.question.label" })}
        data-testid={TID_LIBRARY_QUESTION}
        className="max-h-48 min-h-8 flex-1 rounded-none border-0 bg-transparent px-2 py-1 focus-visible:ring-0 compact-web:text-mobile-input-safe"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.shiftKey || isComposingKey(event)) return;
          event.preventDefault();
          if (canSend) onSend();
        }}
      />
      <ControlHintTooltip title={sendLabel}>
        <Button
          type="button"
          size="icon-lg"
          aria-label={sendLabel}
          disabled={!canSend}
          data-testid={TID_LIBRARY_QUESTION_SEND}
          onClick={onSend}
        >
          {sending ? <Spinner /> : <ArrowUpIcon className="size-4" aria-hidden="true" />}
        </Button>
      </ControlHintTooltip>
    </div>
  );
}
