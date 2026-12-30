import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ConnectorError } from "@mcode/shared";
import { createServiceLogger } from "#src/logger/serviceLogger.js";
import { getMcodeDataRootDir } from "#src/paths.js";
import type { PluginConnectorRuntime, PluginConnectorRuntimeDeps } from "../ports.js";
import { ConnectorProcesses } from "./connectorProcesses.js";
import { DEFAULT_TIMINGS, type RuntimeTimings } from "./limits.js";
import { createPluginDriver } from "./pluginDriver.js";
import { ProcessLedger } from "./processLedger.js";

/** 管理插件连接器的全部进程。没有登录、没有账号在用时，一个进程也没有。 */
export function createPluginConnectorRuntime(
  options: PluginConnectorRuntimeDeps,
  timings: Partial<RuntimeTimings> = {},
): PluginConnectorRuntime {
  const logger = options.logger ?? createServiceLogger("connector-plugins");
  const ledger = new ProcessLedger(
    () => join(getMcodeDataRootDir(), "connector-plugins", "processes"),
    logger,
  );
  const deps = { now: Date.now, ...options, logger, ledger };
  const allTimings = { ...DEFAULT_TIMINGS, ...timings };
  const connectors = new Set<ConnectorProcesses>();
  let disposed = false;

  // 上次被强制结束时留下的，不等用到那个账号，现在就结束。
  void ledger.sweep();

  const stop = async (
    matches: (connector: ConnectorProcesses) => boolean,
    code: "connector-disabled" | "interrupted",
  ) => {
    const matched = [...connectors].filter(matches);
    const reason = new ConnectorError(code);
    await Promise.all(matched.map((connector) => connector.stop(reason)));
    for (const connector of matched) connectors.delete(connector);
  };

  return {
    createDriver(launch) {
      if (disposed) throw new ConnectorError("interrupted");
      const { id } = launch.descriptor;
      // 换了版本：旧的一份停下来，用它建立的会话不能再启动进程。
      const replaced = stop((connector) => connector.id === id, "interrupted");
      const processes = new ConnectorProcesses(launch, deps, allTimings, replaced);
      connectors.add(processes);
      return createPluginDriver(launch, processes);
    },
    stop: (connectorId, reason) =>
      stop(
        ({ id }) => id === connectorId,
        reason === "replaced" ? "interrupted" : "connector-disabled",
      ),
    async dispose() {
      disposed = true;
      const remaining = [...connectors];
      const stopped = stop(() => true, "interrupted");
      await Promise.race([stopped, delay(allTimings.disposeMs, undefined, { ref: false })]);
      for (const connector of remaining) connector.terminate();
      await stopped;
    },
  };
}
