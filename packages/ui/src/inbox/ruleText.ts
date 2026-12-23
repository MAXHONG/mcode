import { useCallback, useMemo } from "react";
import type { InboxAutoReplyRule } from "@mcode/shared";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useConversationTitle, useInboxText } from "./inboxText.js";

/** 一周从星期一开始排；数值和规则里的一致，0 是星期日。 */
export const WEEK: readonly number[] = [1, 2, 3, 4, 5, 6, 0];

/** 2023-01-01 是星期日，用来取各地语言里的星期名称。 */
export function useWeekdayName(): (day: number) => string {
  const { locale } = useMcodeIntl();
  return useMemo(() => {
    const format = new Intl.DateTimeFormat(locale, { weekday: "short" });
    return (day) => format.format(new Date(2023, 0, 1 + day));
  }, [locale]);
}

/** 对谁、什么时候、隔多久，写成几句话。列表和开启前的确认用同一份。 */
export function useRuleText() {
  const text = useInboxText();
  const titleOf = useConversationTitle();
  const dayName = useWeekdayName();
  const scope = useCallback(
    (rule: Pick<InboxAutoReplyRule, "scope" | "conversations">) => {
      if (rule.scope.kind === "all-direct") return text("rules.scope.all");
      const names = (rule.conversations ?? []).map(titleOf);
      return names.length > 0
        ? text("rules.scope.names", { names: names.join(text("rules.separator")) })
        : text("rules.scope.count", { count: rule.scope.conversationIds.length });
    },
    [text, titleOf],
  );
  const schedule = useCallback(
    ({ schedule: value }: Pick<InboxAutoReplyRule, "schedule">) => {
      if (value.kind === "always") return text("rules.schedule.always");
      const days =
        value.days.length === 7
          ? text("rules.schedule.everyDay")
          : WEEK.filter((day) => value.days.includes(day))
              .map(dayName)
              .join(text("rules.separator"));
      const overnight = value.to <= value.from;
      return text(overnight ? "rules.schedule.overnight" : "rules.schedule.weekly", {
        days,
        from: value.from,
        to: value.to,
      });
    },
    [dayName, text],
  );
  const interval = useCallback(
    (hours: number) =>
      hours === 24
        ? text("rules.interval.day")
        : hours % 24 === 0
          ? text("rules.interval.days", { count: hours / 24 })
          : text("rules.interval.hours", { count: hours }),
    [text],
  );
  return { scope, schedule, interval };
}
