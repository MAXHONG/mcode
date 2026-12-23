import { useCallback, useMemo } from "react";
import type { ConnectorDescriptor, ConnectorText } from "@mcode/shared";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";

/** 连接器自带的文字只有两种语言，其他界面语言显示英文，与 `connections.*` 文案的回退一致。 */
export function useConnectorText(): (text: ConnectorText) => string {
  const { locale } = useMcodeIntl();
  return useCallback((text) => text[locale === "zh-CN" ? "zh-CN" : "en-US"], [locale]);
}

/** 几项授权的名称连成一句；说明里没有的授权显示它的 id。 */
export function useGrantNames(
  connector: ConnectorDescriptor,
): (grantIds: readonly string[]) => string {
  const { intl } = useMcodeIntl();
  const text = useConnectorText();
  return useCallback(
    (grantIds) =>
      grantIds
        .map((id) => {
          const grant = connector.grants.find((item) => item.id === id);
          return grant ? text(grant.title) : id;
        })
        .join(intl.formatMessage({ id: "common.listSeparator" })),
    [connector, intl, text],
  );
}

export interface ConnectorFormats {
  count(value: number): string;
  /** 当天只写时分，其他日期带月日。 */
  time(timestamp: number): string;
}

export function useConnectorFormats(): ConnectorFormats {
  const { locale } = useMcodeIntl();
  return useMemo(() => {
    const number = new Intl.NumberFormat(locale);
    const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" });
    const date = new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
    return {
      count: (value) => number.format(value),
      time: (timestamp) =>
        new Date(timestamp).toDateString() === new Date().toDateString()
          ? clock.format(timestamp)
          : date.format(timestamp),
    };
  }, [locale]);
}
