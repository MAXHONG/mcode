import { PlugIcon } from "lucide-react";
import type { ConnectorDescriptor } from "@mcode/shared";
import { DingDingChannelIcon, FeishuChannelIcon } from "@/assets/channel-icons/index.js";
import { cn } from "@/components/lib/utils.js";

const ICON_SOURCE: Record<ConnectorDescriptor["icon"], string | null> = {
  dingtalk: DingDingChannelIcon,
  feishu: FeishuChannelIcon,
  generic: null,
};

export function ConnectorIcon({
  icon,
  className,
}: {
  icon: ConnectorDescriptor["icon"];
  className?: string;
}) {
  // 服务比界面新时可能出现没见过的图标，按通用图标显示。
  const source = ICON_SOURCE[icon] ?? null;
  return source ? (
    <img
      src={source}
      alt=""
      aria-hidden="true"
      className={cn("size-5 shrink-0 object-contain", className)}
    />
  ) : (
    <PlugIcon
      className={cn("size-5 shrink-0 text-foreground-subtle", className)}
      aria-hidden="true"
    />
  );
}
