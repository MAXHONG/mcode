import type { ConnectorDescriptor, ConnectorText } from "@mcode/shared";
import { syncIntervalMinutes } from "./schedule.js";

/**
 * 与产品无关、每个连接器都要在连接前说清楚的事，由核心统一加上：多久检查一次，检索词会不会发给平台。
 * 用户在哪里看到说明卡，就要在哪里带上，包括允许插件连接器之前。
 */
export function withCoreNotices(descriptor: ConnectorDescriptor): ConnectorDescriptor {
  const { title, capabilities } = descriptor;
  if (!capabilities.documents) return descriptor;
  const minutes = syncIntervalMinutes(descriptor);
  const hours = minutes / 60;
  const every = Number.isInteger(hours)
    ? { "zh-CN": `${hours} 小时`, "en-US": hours === 1 ? "hour" : `${hours} hours` }
    : { "zh-CN": `${minutes} 分钟`, "en-US": `${minutes} minutes` };
  const notices: ConnectorText[] = [
    ...descriptor.notices,
    {
      "zh-CN": `Mcode 大约每 ${every["zh-CN"]}检查一次有没有新的和改过的文档，连接后也可以随时点“立即同步”。`,
      "en-US": `Mcode checks for new and changed documents about every ${every["en-US"]}. After connecting, you can also select Sync now at any time.`,
    },
  ];
  if (capabilities.documents.search) {
    notices.push({
      "zh-CN": `提问时如果文档太多、不能逐篇打开，Mcode 会把检索词发给${title["zh-CN"]}自己的搜索，用来决定先看哪几篇。检索词由 AI 按你的问题挑选，可能包括它在其他文档里查到的词。连接后可以在同步设置里关闭。`,
      "en-US": `When there are too many documents to open one by one, Mcode sends search terms to ${title["en-US"]}'s own search to decide which ones to read first. AI picks the terms for your question, and they may include words it found in other documents. You can turn this off in the sync settings after connecting.`,
    });
  }
  return { ...descriptor, syncIntervalMinutes: minutes, notices };
}
