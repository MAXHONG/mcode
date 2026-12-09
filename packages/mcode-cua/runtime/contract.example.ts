/**
 * mcode-cua-runtime 标准调用示例：展示常驻原生守护进程的单次健康检查与释放流程。
 */
import type { NativeDaemonClientContract } from "./contract.js";

export async function exampleCheckNativeCuaDaemon(
  client: NativeDaemonClientContract,
): Promise<unknown> {
  return await client.call("health", {});
}
