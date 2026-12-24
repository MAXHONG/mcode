import type { ConnectorDriver } from "#src/connectors/driver.js";
import { delay } from "#src/connectors/driverKit.js";
import type { FeishuDriverOptions } from "./contract.js";
import { feishuDescriptor } from "./descriptor.js";
import { editableKind, recognizeDocument } from "./editing/index.js";
import { openSession } from "./session.js";
import { signIn } from "./signIn.js";

export type { FeishuDriverOptions } from "./contract.js";

/** 飞书和 Lark 的连接器：读文档和改文档、收消息和发消息。登录、令牌和接口细节都在这个目录里，外面只看到驱动格式。 */
export function createFeishuDriver(options: FeishuDriverOptions = {}): ConnectorDriver {
  const wait = options.delay ?? delay;
  return {
    descriptor: feishuDescriptor(options),
    recognizeDocument,
    editableKind,
    signIn: (request, prompter, context) => signIn({ context, prompter, options, wait }, request),
    open: (context) => openSession(context, options, wait),
  };
}
