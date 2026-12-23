import type { ConnectorSession, ConnectorSessionContext } from "../connectors/driver.js";
import type { DingtalkDriverOptions } from "./contract.js";
import { createDingtalkDriver } from "./index.js";

/** 示例：测试时换成本机假服务，并把重试的等待缩短。正式使用时不传选项。 */
const againstFakeService: DingtalkDriverOptions = {
  mcpOrigin: "http://127.0.0.1:18790",
  delay: async (_ms, signal) => signal.throwIfAborted(),
  cli: {
    npmOrigin: "http://127.0.0.1:18791",
    gatewayUrl: "http://127.0.0.1:18792",
    environment: { DWS_ALLOW_HTTP_ENDPOINTS: "1", DWS_TRUSTED_DOMAINS: "127.0.0.1" },
  },
};

/** 示例：打开一个会话并数出“我的文档”里有几篇。打开时不联网，第一次列目录才连接。 */
export async function countMyDocuments(context: ConnectorSessionContext): Promise<number> {
  const session: ConnectorSession = createDingtalkDriver(againstFakeService).open(context);
  try {
    let count = 0;
    const batches = session.documents?.list({ remoteId: "my" }, context.signal) ?? [];
    for await (const batch of batches) count += batch.length;
    return count;
  } finally {
    await session.close();
  }
}

/** 示例：读完一段时间里的消息。中途失败会抛错，已经读到的不能当成全部。 */
export async function countRecentMessages(
  context: ConnectorSessionContext,
  range: { from: number; to: number },
): Promise<number> {
  const session: ConnectorSession = createDingtalkDriver(againstFakeService).open(context);
  try {
    let count = 0;
    for await (const { messages } of session.messages?.poll(range, context.signal) ?? [])
      count += messages.length;
    return count;
  } finally {
    await session.close();
  }
}
