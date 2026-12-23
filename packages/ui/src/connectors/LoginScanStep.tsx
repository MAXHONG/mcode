import { useEffect, useState } from "react";
import QRCode from "qrcode";
import type { ConnectorDescriptor, ConnectorLoginStep } from "@mcode/shared";
import { TID_CONNECTIONS_LOGIN_QR } from "@mcode/shared/test-ids";
import { Spinner } from "@/components/ui/spinner.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import { PanelNotice } from "@/panel-kit/index.js";
import { isOfficialLoginUrl } from "./connectorView.js";
import { LoginCountdown, OpenLoginPageButton } from "./LoginLink.js";

export function LoginScanStep({
  connector,
  step,
}: {
  connector: ConnectorDescriptor;
  step: Extract<ConnectorLoginStep, { kind: "scan" }>;
}) {
  const { intl } = useMcodeIntl();
  const text = (id: string) => intl.formatMessage({ id: `connections.login.${id}` });
  if (!isOfficialLoginUrl(step.url, connector.loginHosts)) {
    return <PanelNotice tone="danger">{text("unofficialLink")}</PanelNotice>;
  }
  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-start">
      <LoginQrCode url={step.url} />
      <div className="flex w-full min-w-0 flex-1 flex-col items-center gap-3 sm:items-start">
        {step.userCode ? (
          <div className="flex w-full flex-col items-center gap-1 rounded-xl bg-surface px-3 py-2 sm:items-start">
            <span className="text-ui-sm text-foreground">{text("userCode")}</span>
            <span className="break-all font-mono text-ui-lg font-medium text-foreground select-text">
              {step.userCode}
            </span>
          </div>
        ) : null}
        <div className="flex items-center gap-2 text-ui-base text-foreground-subtle">
          <Spinner className="size-3.5" />
          {text("waitingScan")}
        </div>
        <OpenLoginPageButton url={step.url} variant="outline" />
        <LoginCountdown expiresAt={step.expiresAt} />
      </div>
    </div>
  );
}

/** 深色主题下部分扫码软件认不出深色底，因此固定白底黑码。 */
function LoginQrCode({ url }: { url: string }) {
  const { intl } = useMcodeIntl();
  const [image, setImage] = useState<{ status: "loading" | "failed" } | { src: string }>({
    status: "loading",
  });
  useEffect(() => {
    let active = true;
    QRCode.toDataURL(url, { margin: 1, width: 384 }).then(
      (src) => {
        if (active) setImage({ src });
      },
      (error: unknown) => {
        logger.warn("[connectors] 二维码生成失败", {
          error: error instanceof Error ? error.name : typeof error,
        });
        if (active) setImage({ status: "failed" });
      },
    );
    return () => {
      active = false;
    };
  }, [url]);

  return (
    <div className="flex size-48 shrink-0 items-center justify-center rounded-xl border border-border bg-white p-2 text-center text-ui-sm text-neutral-600">
      {"src" in image ? (
        <img
          src={image.src}
          alt={intl.formatMessage({ id: "connections.login.qrAlt" })}
          className="size-full"
          data-testid={TID_CONNECTIONS_LOGIN_QR}
        />
      ) : image.status === "failed" ? (
        intl.formatMessage({ id: "connections.login.qrFailed" })
      ) : (
        <Spinner />
      )}
    </div>
  );
}
