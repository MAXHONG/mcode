import { ExternalLinkIcon, RefreshCwIcon, TriangleAlertIcon } from "lucide-react";
import { TID_COMPANY_SITE_FAILURE } from "@mcode/shared/test-ids";
import { Button } from "@/components/ui/button.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import type { CompanySiteFailure } from "./useCompanySiteGuest.js";

const FAILURE_TITLE: Record<CompanySiteFailure["kind"], string> = {
  load: "companySites.failure.load",
  certificate: "companySites.failure.certificate",
  empty: "companySites.failure.empty",
  crashed: "companySites.failure.crashed",
  closed: "companySites.failure.closed",
};

/** 打不开时的说明。官方登录页顶上已经有别的登录方式，不传 onOpenExternal，用 hint 说明。 */
export function CompanySiteFailureState({
  failure,
  hint,
  onRetry,
  onOpenExternal,
}: {
  failure: CompanySiteFailure;
  hint?: string;
  onRetry: () => void;
  onOpenExternal?: () => void;
}) {
  const { intl } = useMcodeIntl();
  return (
    <div
      className="absolute inset-0 z-10 flex items-center justify-center bg-background px-6"
      data-testid={TID_COMPANY_SITE_FAILURE}
    >
      <div className="flex max-w-sm flex-col items-center gap-2 pb-10 text-center">
        <TriangleAlertIcon className="mb-2 size-6 text-warning" aria-hidden="true" />
        <h3 className="text-ui-base font-medium text-foreground">
          {intl.formatMessage({ id: FAILURE_TITLE[failure.kind] })}
        </h3>
        {hint ? <p className="text-ui-base text-foreground-subtle">{hint}</p> : null}
        {"detail" in failure && failure.detail ? (
          <p className="font-mono text-ui-sm break-all text-foreground-subtle">{failure.detail}</p>
        ) : null}
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          <Button type="button" variant="outline" size="lg" onClick={onRetry}>
            <RefreshCwIcon />
            {intl.formatMessage({ id: "common.retry" })}
          </Button>
          {onOpenExternal ? (
            <Button type="button" variant="outline" size="lg" onClick={onOpenExternal}>
              <ExternalLinkIcon />
              {intl.formatMessage({ id: "companySites.openExternal" })}
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
