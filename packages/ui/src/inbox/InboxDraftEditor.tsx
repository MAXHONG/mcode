import { useMemo, useRef, type KeyboardEvent, type RefObject } from "react";
import { findBlanks } from "@mcode/shared";
import { TID_INBOX_BLANK, TID_INBOX_DRAFT_INPUT } from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { useInboxText } from "./inboxText.js";

/** 底下的高亮层和上面的输入框必须逐字对齐，排版只能写在这里。 */
const TEXT_CLASS =
  "col-start-1 row-start-1 px-3 py-2 text-ui-base leading-6 whitespace-pre-wrap [overflow-wrap:anywhere] compact-web:text-mobile-input-safe";

/**
 * 草稿输入框。AI 没有把握的地方写成【】，这里标出来。
 * textarea 不能给部分文字加底色，因此在下面垫一层只有底色的同样文字。
 */
export function InboxDraftEditor({
  value,
  placeholder,
  onChange,
  onSubmit,
}: {
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  /** Ctrl/Cmd + 回车：打开确认框，不是直接发送。 */
  onSubmit: () => void;
}) {
  const text = useInboxText();
  const input = useRef<HTMLTextAreaElement>(null);
  const blanks = useMemo(() => findBlanks(value), [value]);

  const submitByKey = (event: KeyboardEvent) => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
    // 输入法组字时的回车是在选字。
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    event.preventDefault();
    onSubmit();
  };

  return (
    <>
      <div className="max-h-40 shrink-0 overflow-y-auto rounded-lg border border-input-border bg-input transition-colors focus-within:border-input-border-focused focus-within:bg-input-focused hover:border-input-border-hover focus-within:hover:border-input-border-focused @3xl/inbox:max-h-48">
        <div className="grid">
          <div aria-hidden="true" className={cn(TEXT_CLASS, "min-h-20 text-transparent")}>
            <HighlightedBlanks value={value} blanks={blanks} />
            {/* 结尾的换行没有内容时不占高度，光标会落到看不见的地方。 */}
            {"\u200b"}
          </div>
          <textarea
            ref={input}
            value={value}
            placeholder={placeholder}
            aria-label={text("draft.label")}
            data-testid={TID_INBOX_DRAFT_INPUT}
            className={cn(
              TEXT_CLASS,
              "relative h-full w-full resize-none overflow-hidden bg-transparent text-foreground outline-none placeholder:text-foreground-subtle",
            )}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={submitByKey}
          />
        </div>
      </div>
      {blanks.length > 0 ? <BlankNotice input={input} blanks={blanks} /> : null}
    </>
  );
}

type Blanks = ReturnType<typeof findBlanks>;

function HighlightedBlanks({ value, blanks }: { value: string; blanks: Blanks }) {
  let end = 0;
  return (
    <>
      {blanks.map((blank) => {
        const before = value.slice(end, blank.start);
        end = blank.end;
        return (
          <span key={blank.start}>
            {before}
            <mark className="rounded-sm bg-warning-surface text-transparent">{blank.text}</mark>
          </span>
        );
      })}
      {value.slice(end)}
    </>
  );
}

function BlankNotice({
  input,
  blanks,
}: {
  input: RefObject<HTMLTextAreaElement | null>;
  blanks: Blanks;
}) {
  const text = useInboxText();
  return (
    <p
      className="flex flex-wrap items-baseline gap-x-1 text-ui-sm leading-6 text-warning-surface-foreground"
      role="status"
    >
      <span>{text("draft.blanks", { count: blanks.length })}</span>
      {blanks.map((blank) => (
        <button
          key={blank.start}
          type="button"
          className="max-w-full rounded-sm text-left underline underline-offset-2 outline-none [overflow-wrap:anywhere] hover:text-foreground focus-visible:ring-2 focus-visible:ring-input-border-focused"
          data-testid={TID_INBOX_BLANK}
          onClick={() => {
            input.current?.focus();
            input.current?.setSelectionRange(blank.start, blank.end);
          }}
        >
          {blank.text}
        </button>
      ))}
    </p>
  );
}
