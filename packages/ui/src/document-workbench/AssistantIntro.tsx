import { FileCheck2Icon } from "lucide-react";
import { Button } from "@/components/ui/button.js";
import { useWorkbenchText } from "./workbenchText.js";

const EXAMPLES = ["filter", "fill", "comments"] as const;

/** 还没有说过话时：能做什么、内容会发给谁。点例子只填进输入框，不会直接发。 */
export function AssistantIntro({
  model,
  onChangeModel,
  onExample,
}: {
  /** 会用到的模型；还没有选或没读到时为 null。 */
  model: string | null;
  onChangeModel(): void;
  onExample(text: string): void;
}) {
  const { text } = useWorkbenchText();
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-6">
      <div className="m-auto flex w-full max-w-sm flex-col gap-4">
        <div className="flex flex-col gap-1">
          <FileCheck2Icon className="mb-1 size-5 text-foreground-subtle" aria-hidden="true" />
          <h2 className="text-ui-lg font-medium text-foreground">{text("intro.title")}</h2>
          <p className="text-ui-base text-foreground-subtle">{text("intro.description")}</p>
        </div>
        <ul className="flex flex-col gap-1.5">
          {EXAMPLES.map((example) => (
            <li key={example}>
              <Button
                type="button"
                variant="outline"
                size="lg"
                className="h-auto w-full justify-start py-1.5 text-left whitespace-normal"
                onClick={() => onExample(text(`intro.example.${example}`))}
              >
                {text(`intro.example.${example}`)}
              </Button>
            </li>
          ))}
        </ul>
        {model ? (
          <p className="text-ui-sm text-foreground-subtle">
            {text("intro.model", { model })}
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto px-1 text-ui-sm"
              onClick={onChangeModel}
            >
              {text("model.change")}
            </Button>
          </p>
        ) : null}
      </div>
    </div>
  );
}
