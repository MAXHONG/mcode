// 收起的浮窗上方弹出的回答气泡（spec：docs/ui/side-pane-full-view.md）。
import { useMemo } from "react";
import { XIcon } from "lucide-react";
import {
  TID_SIDE_PANE_FULL_VIEW_ANSWER_ACTION,
  TID_SIDE_PANE_FULL_VIEW_ANSWER_BUBBLE,
  TID_SIDE_PANE_FULL_VIEW_ANSWER_BUBBLE_CLOSE,
  TID_SIDE_PANE_FULL_VIEW_ANSWER_OPEN,
} from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import type { FloatingAnchor, FloatingAnswer } from "@/side-pane-full-view/contract.js";
import { resolveFloatingAnswerPreview } from "@/side-pane-full-view/model.js";

/** 全局样式清掉了焦点描边和阴影；这里的按钮会真的退回改动，用伪元素画一圈，键盘停在哪里要看得出。 */
const FOCUS_CLASS =
  "relative focus-visible:after:pointer-events-none focus-visible:after:absolute focus-visible:after:-inset-1 focus-visible:after:rounded-[inherit] focus-visible:after:border-2 focus-visible:after:border-foreground focus-visible:after:content-['']";

export function AnswerBubble({
  answer,
  anchor,
  onOpen,
  onDismiss,
}: {
  answer: FloatingAnswer;
  anchor: FloatingAnchor;
  onOpen(): void;
  onDismiss(): void;
}) {
  const { intl } = useMcodeIntl();
  const { text, details } = answer;
  const preview = useMemo(() => resolveFloatingAnswerPreview(text), [text]);
  const action = details?.action ?? null;
  return (
    // 顶部吸附位置时放在浮窗下方。
    <div
      data-testid={TID_SIDE_PANE_FULL_VIEW_ANSWER_BUBBLE}
      role={details ? "status" : undefined}
      className={cn(
        "absolute inset-x-0 z-20",
        anchor.startsWith("top") ? "top-full mt-2" : "bottom-full mb-2",
      )}
    >
      {details ? (
        <div className="flex w-full flex-col gap-2 rounded-2xl border border-border bg-background px-4 py-3 shadow-lg">
          <p className="line-clamp-2 text-ui-base font-medium break-words text-foreground">
            {preview}
          </p>
          {details.lines.map((line, index) => (
            <p
              key={index}
              className="line-clamp-2 text-ui-base break-words whitespace-pre-line text-foreground"
            >
              {line}
            </p>
          ))}
          <div className="mt-0.5 flex flex-wrap items-center gap-2">
            <Button
              type="button"
              className={FOCUS_CLASS}
              data-testid={TID_SIDE_PANE_FULL_VIEW_ANSWER_OPEN}
              onClick={onOpen}
            >
              {details.openLabel}
            </Button>
            {action ? (
              <Button
                type="button"
                variant="outline"
                className={FOCUS_CLASS}
                data-testid={TID_SIDE_PANE_FULL_VIEW_ANSWER_ACTION}
                onClick={() => {
                  onDismiss();
                  action.run();
                }}
              >
                {action.label}
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <button
          type="button"
          aria-label={intl.formatMessage({ id: "sidePane.fullView.openAnswer" })}
          className="block w-full cursor-pointer rounded-2xl border border-border bg-background px-4 py-3 text-left shadow-lg transition-colors hover:bg-hover"
          onClick={onOpen}
        >
          <span className="line-clamp-2 text-ui-base text-foreground">{preview}</span>
        </button>
      )}
      <Button
        type="button"
        variant="outline"
        size="icon-sm"
        data-testid={TID_SIDE_PANE_FULL_VIEW_ANSWER_BUBBLE_CLOSE}
        aria-label={intl.formatMessage({ id: "common.close" })}
        className="absolute -top-2 -left-2 rounded-full border bg-background shadow-sm"
        // 关闭不夺走输入框焦点，避免抽屉因焦点进出闪一下。
        onMouseDown={(event) => event.preventDefault()}
        onClick={onDismiss}
      >
        <XIcon className="size-3" />
      </Button>
    </div>
  );
}
