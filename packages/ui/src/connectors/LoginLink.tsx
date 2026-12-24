import { ExternalLinkIcon } from "lucide-react";
import { TID_CONNECTIONS_LOGIN_OPEN } from "@mcode/shared/test-ids";
import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button.js";
import { useOptionalPlatform } from "@/hooks/usePlatform.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { useCountdown } from "./useCountdown.js";

/** 用系统浏览器打开官方登录页，只在用户点击后；网页版是用户自己的浏览器。 */
export function OpenLoginPageButton({
  url,
  label,
  ...props
}: { url: string; label?: string } & Pick<ComponentProps<typeof Button>, "variant">) {
  const { intl } = useMcodeIntl();
  const platform = useOptionalPlatform();
  return (
    <Button
      type="button"
      size="lg"
      data-testid={TID_CONNECTIONS_LOGIN_OPEN}
      onClick={() => platform?.openExternal(url)}
      {...props}
    >
      <ExternalLinkIcon data-icon="inline-start" aria-hidden="true" />
      {label ?? intl.formatMessage({ id: "connections.openInBrowser" })}
    </Button>
  );
}

/**
 * 到期时间来自运行 Mcode 的电脑，网页版的浏览器时钟可能对不上，
 * 所以到点只提醒可能过期，是否真的过期以服务返回的步骤为准。
 */
export function LoginCountdown({ expiresAt }: { expiresAt: number }) {
  const { intl } = useMcodeIntl();
  const remaining = useCountdown(expiresAt);
  return (
    // 每秒都在变，不让读屏软件反复念。
    <span className="text-ui-sm tabular-nums text-foreground-subtle" aria-live="off">
      {remaining
        ? intl.formatMessage({ id: "connections.login.expiresIn" }, { time: remaining })
        : intl.formatMessage({ id: "connections.login.maybeExpired" })}
    </span>
  );
}
