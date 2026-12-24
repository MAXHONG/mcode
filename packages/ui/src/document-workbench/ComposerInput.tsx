import { ArrowUpIcon } from "lucide-react";
import { TID_ASSISTANT_INPUT, TID_ASSISTANT_SEND } from "@mcode/shared/test-ids";
import { ControlHintTooltip } from "@/ControlHintTooltip.js";
import { Button } from "@/components/ui/button.js";
import { Spinner } from "@/components/ui/spinner.js";
import { Textarea } from "@/components/ui/textarea.js";
import { useWorkbenchText } from "./workbenchText.js";

export function ComposerInput({
  value,
  placeholder,
  sending,
  tooLong,
  disabled,
  onChange,
  onSend,
}: {
  value: string;
  placeholder: string;
  sending: boolean;
  /** 超过了上限。不用 maxLength：粘贴的内容会被悄悄截掉。 */
  tooLong: boolean;
  /** 现在不能发，例如正在退回；话可以先写着。 */
  disabled: boolean;
  onChange(value: string): void;
  onSend(): void;
}) {
  const { text } = useWorkbenchText();
  const canSend = !disabled && !tooLong && !sending && value.trim().length > 0;
  return (
    <div className="flex shrink-0 items-end gap-2 rounded-xl border border-input-border bg-input p-2 transition-colors focus-within:border-input-border-focused focus-within:bg-input-focused hover:border-input-border-hover">
      <Textarea
        rows={1}
        value={value}
        // 禁用会让输入框丢掉焦点，发送完就没法接着打字。
        readOnly={sending}
        aria-busy={sending}
        placeholder={placeholder}
        aria-label={text("input.label")}
        aria-invalid={tooLong}
        data-testid={TID_ASSISTANT_INPUT}
        data-focus-fallback=""
        className="max-h-40 min-h-8 flex-1 rounded-none border-0 bg-transparent px-2 py-1 focus-visible:ring-0 aria-invalid:ring-0 compact-web:text-mobile-input-safe"
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // 输入法组合期间按 Enter 是在选候选词。
          const composing = event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229;
          if (event.key !== "Enter" || event.shiftKey || composing) return;
          event.preventDefault();
          if (canSend) onSend();
        }}
      />
      <ControlHintTooltip title={text("input.send")}>
        <Button
          type="button"
          size="icon-lg"
          aria-label={text("input.send")}
          disabled={!canSend}
          data-testid={TID_ASSISTANT_SEND}
          onClick={onSend}
        >
          {sending ? <Spinner /> : <ArrowUpIcon className="size-4" aria-hidden="true" />}
        </Button>
      </ControlHintTooltip>
    </div>
  );
}
