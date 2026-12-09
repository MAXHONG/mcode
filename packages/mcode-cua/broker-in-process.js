import { IN_PROCESS_BROKER_SOCKET } from "./broker-socket-path.js";

/**
 * 开源跨平台 Computer Use 运行时（packages/mcode-cua/index.js）直接在进程内调用
 * Linux（X11/Wayland/AT-SPI2）、macOS 与 Windows 原生能力，不依赖闭源 native addon。
 * 返回标准进程内 broker 句柄以接入 node-repl-host 的 CUA 生命周期。
 */
export async function startInProcessComputerUseBroker(options = {}) {
  const socketPath =
    typeof options?.socketPath === "string" && options.socketPath.trim()
      ? options.socketPath.trim()
      : IN_PROCESS_BROKER_SOCKET;
  return {
    socketPath,
    async stop() {},
  };
}
