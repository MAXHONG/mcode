import { useMemo } from "react";
import { INBOX_BROADCAST_CHANNEL, type IInboxSettingsService } from "@mcode/services";
import type { InboxAutoReplyRule } from "@mcode/shared";
import { useServiceQuery, type ServiceQuery } from "@/panel-kit/index.js";
import { reportInboxFailure } from "./inboxErrors.js";
import { useInboxServices } from "./useInboxServices.js";

export type InboxRuleList = ServiceQuery<
  InboxAutoReplyRule[],
  ReturnType<typeof reportInboxFailure>
>;

/** 由整页持有：规则被自动停用时，停在别的标签也要看得到。 */
export function useInboxRules(service: IInboxSettingsService | null): InboxRuleList {
  const { broadcast } = useInboxServices();
  const load = useMemo(() => (service ? () => service.listRules() : null), [service]);
  return useServiceQuery(load, {
    broadcast,
    channel: INBOX_BROADCAST_CHANNEL,
    active: true,
    report: (error) => reportInboxFailure("rules", error),
  });
}
