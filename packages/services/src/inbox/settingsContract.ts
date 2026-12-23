import {
  ServiceChannels,
  type InboxAutoReplyEdit,
  type InboxAutoReplyRule,
  type InboxOverview,
  type InboxSettings,
} from "@mcode/shared";
import { createServiceDescriptor } from "#src/descriptors.js";

/** 收件箱的设置和固定自动回复规则。只在电脑上改，手机不提供这个服务。 */
export interface IInboxSettingsService {
  /** 只改给出的项。指定模型即表示允许把消息发给它，为 null 时收回。 */
  saveSettings(input: Partial<InboxSettings>): Promise<InboxOverview>;
  listRules(): Promise<InboxAutoReplyRule[]>;
  /** 返回最新的全部规则。 */
  editRule(input: InboxAutoReplyEdit): Promise<InboxAutoReplyRule[]>;
}

export const IInboxSettingsService = createServiceDescriptor<IInboxSettingsService>(
  ServiceChannels.InboxSettings,
);
