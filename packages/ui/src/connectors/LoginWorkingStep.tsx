import type { ConnectorLoginStep } from "@mcode/shared";
import { TID_CONNECTIONS_LOGIN, testId } from "@mcode/shared/test-ids";
import { Progress } from "@/components/ui/progress.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useConnectorText } from "./connectorText.js";
import { WaitingText } from "./WaitingText.js";

/** 用户这边已经做完，在等平台、下载或自动选知识库。 */
export function LoginWorkingStep({
  step,
  connected,
}: {
  step: Extract<ConnectorLoginStep, { kind: "working" }>;
  /** 已经有授权存下来了。 */
  connected: boolean;
}) {
  const { intl, locale } = useMcodeIntl();
  const text = useConnectorText();
  const { progress } = step;
  const ratio = progress?.ratio ?? null;
  return (
    <div className="flex grow flex-col items-center justify-center gap-3 py-10">
      <WaitingText>
        {progress
          ? text(progress.text)
          : intl.formatMessage({
              id: connected ? "connections.login.workingNext" : "connections.login.working",
            })}
      </WaitingText>
      {progress && ratio !== null ? (
        <div className="flex w-full max-w-sm items-center gap-3">
          <Progress
            value={ratio * 100}
            // 公用组件不往外传数值，读屏软件要另外给。
            aria-valuenow={Math.round(ratio * 100)}
            className="bg-border"
            aria-label={text(progress.text)}
            data-testid={testId(TID_CONNECTIONS_LOGIN, "progress")}
          />
          {/* 进度条自己会报数，文字不让读屏软件跟着反复念。 */}
          <span
            aria-hidden="true"
            className="w-10 shrink-0 text-right text-ui-sm tabular-nums text-foreground-subtle"
          >
            {new Intl.NumberFormat(locale, { style: "percent" }).format(ratio)}
          </span>
        </div>
      ) : null}
    </div>
  );
}
