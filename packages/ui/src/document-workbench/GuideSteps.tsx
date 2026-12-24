import { ExternalLinkIcon } from "lucide-react";
import { ASSISTANT_LIMITS, type AssistantGuide } from "@mcode/shared";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useOpenGuide } from "./useOpenGuide.js";
import { useWorkbenchText } from "./workbenchText.js";

const DAY_MS = 86_400_000;

/** 太久没有核对的步骤可能已经不对，只给官方链接。 */
function isStale(checkedOn: string): boolean {
  const checked = Date.parse(`${checkedOn}-01T00:00:00`);
  return !(Date.now() - checked <= ASSISTANT_LIMITS.guideDays * DAY_MS);
}

/** 接口做不到时，在网页上点哪里。 */
export function GuideSteps({ guide }: { guide: AssistantGuide }) {
  const { locale } = useMcodeIntl();
  const { text, month } = useWorkbenchText();
  const openGuide = useOpenGuide();
  const language = locale === "zh-CN" ? "zh-CN" : "en-US";
  const stale = isStale(guide.checkedOn);
  return (
    <div className="flex min-w-0 flex-col items-start gap-1.5 rounded-lg bg-surface p-2.5 text-ui-sm">
      <p className="font-medium break-words text-foreground">{guide.title[language]}</p>
      {stale ? (
        <p className="text-foreground-subtle">{text("guide.stale")}</p>
      ) : (
        <ol className="flex w-full min-w-0 list-decimal flex-col gap-1 pl-5 text-foreground">
          {guide.steps.map((step, index) => (
            <li key={index} className="break-words">
              {step[language]}
            </li>
          ))}
        </ol>
      )}
      <div className="flex w-full flex-wrap items-center gap-x-3 gap-y-1">
        <Button type="button" variant="outline" size="sm" onClick={() => openGuide(guide.url)}>
          <ExternalLinkIcon data-icon="inline-start" aria-hidden="true" />
          {text("guide.open")}
        </Button>
        {stale ? null : (
          <span className="text-foreground-subtle">
            {text("guide.checkedOn", { month: month(guide.checkedOn) })}
          </span>
        )}
      </div>
    </div>
  );
}
