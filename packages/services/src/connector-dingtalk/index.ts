import type { ConnectorDriver } from "../connectors/driver.js";
import type { DingtalkDriverOptions } from "./contract.js";
import { dingtalkDescriptor } from "./descriptor.js";
import { createDocuments } from "./documents.js";
import { SignIn } from "./signIn.js";
import { ToolCaller } from "./toolCaller.js";

export type { DingtalkDriverOptions } from "./contract.js";

const MCP_ORIGIN = "https://mcp-gw.dingtalk.com";

/** 钉钉官方 MCP：本人在官方页面登录同意，之后只调用固定的只读工具。 */
export function createDingtalkDriver(options: DingtalkDriverOptions = {}): ConnectorDriver {
  const { mcpOrigin = MCP_ORIGIN, delay } = options;
  return {
    descriptor: dingtalkDescriptor,
    signIn: (request, prompter, context) => new SignIn(mcpOrigin, request, prompter, context).run(),
    open(context) {
      const caller = new ToolCaller(context, mcpOrigin, delay);
      return {
        documents: createDocuments(context, caller.call),
        // 钉钉没有提供撤销授权的接口。
        revoke: async () => false,
        close: () => caller.close(),
      };
    },
  };
}
