import { ConnectorError } from "@mcode/shared";

/**
 * 连接器自己的问题。crashed：自己退出了，或启动不了；unresponsive：没有回应；invalid-output：返回的
 * 内容不合格；too-much-memory：占用的内存超过上限。
 */
export type ConnectorFault = "crashed" | "unresponsive" | "invalid-output" | "too-much-memory";

/** 和平台无关：不能让用户以为是平台出错了，去找平台。 */
export function connectorFailed(fault?: ConnectorFault): ConnectorError {
  return new ConnectorError("connector-failed", fault && { detail: fault });
}
