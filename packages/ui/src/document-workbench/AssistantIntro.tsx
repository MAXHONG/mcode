import { SparklesIcon } from "lucide-react";
import { TID_ASSISTANT_INTRO, TID_ASSISTANT_QUESTION } from "@mcode/shared/test-ids";
import { cn } from "@/components/lib/utils.js";
import { Button } from "@/components/ui/button.js";
import { CARD_FOCUS_CLASS } from "./cardFocus.js";
import type { PageNotice } from "./pageNotice.js";
import { useWorkbenchText } from "./workbenchText.js";

const QUESTIONS = ["about", "todos", "numbers"] as const;
const EXAMPLES = ["fill", "comments", "filter"] as const;

/**
 * 还没有说过话时：在看哪一篇、内容会发给谁、能问什么。三个问题点了直接发；要改文档的例子排在后面，点了只填进
 * 输入框，多半要改几个字才能用。
 */
export function AssistantIntro({
  title,
  notice,
  model,
  reader,
  isFirstTime,
  needsModel,
  canAsk,
  canEdit,
  onAsk,
  onExample,
  onChangeModel,
}: {
  /** 网页里的那一篇；没有能问的时为 null，原因在 notice 里。能问时 notice 说的是网页还停在登录页。 */
  title: string | null;
  notice: PageNotice | null;
  /** 会用到的模型；还没有选或没读到时为 null。 */
  model: string | null;
  /** 这一篇在资料库里时，整理资料库用的模型：没有提问，内容也会发给它。不在资料库里时为 null。 */
  reader: string | null;
  /** 还没有用过：多写一句，请用户先确认公司允许。 */
  isFirstTime: boolean;
  needsModel: boolean;
  canAsk: boolean;
  canEdit: boolean;
  onAsk(question: string): void;
  onExample(words: string): void;
  onChangeModel(): void;
}) {
  const { text, title: titleMark } = useWorkbenchText();
  return (
    <div
      // 问题一点就会把文档发出去，只用键盘时也要看得出停在哪个上面。
      className={cn("flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-6", CARD_FOCUS_CLASS)}
      data-testid={TID_ASSISTANT_INTRO}
    >
      <div className="m-auto flex w-full max-w-sm flex-col gap-4">
        <div className="flex flex-col gap-1">
          <SparklesIcon className="mb-1 size-5 text-foreground-subtle" aria-hidden="true" />
          <h2 className="text-ui-lg font-medium break-words text-foreground">
            {title !== null
              ? text("intro.reading", { title: titleMark(title) })
              : text(notice?.tone === "warning" ? "intro.unreadable" : "intro.title")}
          </h2>
          {title === null ? (
            <div className="flex flex-col items-start gap-3 text-ui-base break-words text-foreground-subtle">
              <div className="w-full">{notice?.message}</div>
              {notice?.action}
            </div>
          ) : needsModel ? (
            <div className="flex flex-col items-start gap-3 text-ui-base text-foreground-subtle">
              <p>{text("model.needed")}</p>
              <Button type="button" onClick={onChangeModel}>
                {text("model.choose")}
              </Button>
            </div>
          ) : model ? (
            <p className="text-ui-base break-words text-foreground-subtle">
              {reader
                ? text("intro.modelInLibrary", { reader, model })
                : text("intro.model", { model })}{" "}
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto p-0 text-ui-base"
                onClick={onChangeModel}
              >
                {text("model.change")}
              </Button>
              {isFirstTime ? <span className="mt-1.5 block">{text("intro.firstTime")}</span> : null}
            </p>
          ) : null}
          {title !== null && notice ? (
            <p className="text-ui-base break-words text-foreground-subtle">{notice.message}</p>
          ) : null}
        </div>
        {title === null ? null : (
          <>
            <ul className="flex flex-col gap-1.5">
              {QUESTIONS.map((question) => (
                <li key={question}>
                  <Button
                    type="button"
                    variant="outline"
                    size="lg"
                    className="h-auto w-full justify-start py-1.5 text-left whitespace-normal"
                    disabled={!canAsk}
                    data-testid={TID_ASSISTANT_QUESTION}
                    onClick={() => onAsk(text(`intro.question.${question}`))}
                  >
                    {text(`intro.question.${question}`)}
                  </Button>
                </li>
              ))}
            </ul>
            {canEdit ? (
              <div className="flex flex-col gap-1">
                <p className="text-ui-sm text-foreground-subtle">{text("intro.edit")}</p>
                <ul className="flex flex-col">
                  {EXAMPLES.map((example) => (
                    <li key={example}>
                      <Button
                        type="button"
                        variant="ghost"
                        className="-ml-2 h-auto justify-start px-2 py-1 text-left text-ui-sm whitespace-normal text-foreground-subtle"
                        onClick={() => onExample(text(`intro.example.${example}`))}
                      >
                        {text(`intro.example.${example}`)}
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
