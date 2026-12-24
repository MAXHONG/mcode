import type { ConnectorDriver } from "../connectors/driver.js";
import type { DingtalkDriverOptions } from "./contract.js";
import { readCredential } from "./credentials.js";
import { dingtalkDescriptor } from "./descriptor.js";
import { createDocuments } from "./documents.js";
import { openMessages } from "./dws/messages.js";
import { editableKind } from "./editing/documentKinds.js";
import { createEditing } from "./editing/index.js";
import { recognizeDocument } from "./editing/locate.js";
import { signIn } from "./signIn.js";
import { ToolCaller } from "./toolCaller.js";

export type { DingtalkCliOptions, DingtalkDriverOptions } from "./contract.js";

const MCP_ORIGIN = "https://mcp-gw.dingtalk.com";

/**
 * 钉钉。文档走官方 MCP，消息走官方命令行工具 dws，两边都是本人在官方页面登录同意；
 * 文档只调用名单里的工具，写入的要用户同意过才发；消息只运行固定的命令。
 */
export function createDingtalkDriver(options: DingtalkDriverOptions = {}): ConnectorDriver {
  const { mcpOrigin = MCP_ORIGIN, delay } = options;
  return {
    descriptor: dingtalkDescriptor,
    signIn: (request, prompter, context) =>
      signIn({ ...options, mcpOrigin }, request, prompter, context),
    recognizeDocument,
    editableKind: ({ remoteType }) => editableKind(remoteType),
    open(context) {
      const caller = new ToolCaller(context, mcpOrigin, delay);
      const messages = openMessages(context, options);
      return {
        documents: createDocuments(context, caller.call),
        messages: messages.messages,
        editing: createEditing(context, caller, delay),
        async revoke() {
          const held = readCredential(await context.secrets.read(), "doc");
          const loggedOut = await messages.logOut();
          // 文档的授权没有撤销接口，还连着时要让用户自己去钉钉里撤销。
          return loggedOut && held === null;
        },
        async close() {
          await Promise.all([caller.close(), messages.close()]);
        },
      };
    },
  };
}
