import {
  StdioClientTransport,
  type StdioServerParameters,
} from "@modelcontextprotocol/client/stdio";
import type { JSONRPCMessage } from "@modelcontextprotocol/client";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { win32 } from "node:path";
import { terminateMcpStdioProcessTree } from "./process-tree.js";
import {
  attachProcessToWindowsJobObject,
  type WindowsJobObjectController,
} from "./windows-job-object.js";

type SdkStdioDispose = (this: StdioClientTransport) => Promise<void>;

const sdkDispose = Object.getOwnPropertyDescriptor(StdioClientTransport.prototype, "_dispose")
  ?.value as SdkStdioDispose | undefined;

export type StdioRequestMetaProvider = () => Promise<Record<string, unknown> | undefined>;

export interface StdioProcessExitInfo {
  exitCode: number | null;
  exitedAt: number;
  signal: NodeJS.Signals | null;
  startedAt: number;
}

type ProcessTreeStdioServerParameters = StdioServerParameters & {
  /**
   * 官方 stdio MCP 的逐消息身份载荷提供器。它作为 spawn 参数的非执行字段保留，确保 SDK
   * 为 modern probe 克隆 sibling transport 时，`server/discover` 与正式 session 使用同一注入边界。
   */
  requestMetaProvider?: StdioRequestMetaProvider;
};

export interface ProcessTreeStdioClientTransportOptions {
  windowsJobObjectFactory?: (
    pid: number,
  ) => Promise<WindowsJobObjectController | undefined>;
}

/**
 * SDK 2.0 会为 stdio 版本探测创建一次性兄弟进程，但其私有回收钩子只终止直接子进程。
 * launcher/watchdog 派生的后代会因此变成孤儿；在同一个钩子里先回收整棵进程树，再让
 * SDK 清理 pipe 和读取缓冲区。原型上必须直接拥有 `_dispose`，SDK 才会把该 transport
 * 识别为可安全克隆的探测 transport。
 */
export class ProcessTreeStdioClientTransport extends StdioClientTransport {
  private childProcess?: ChildProcess;
  private lastProcessExit?: StdioProcessExitInfo;
  private readonly requestMetaProvider?: StdioRequestMetaProvider;
  private readonly windowsJobObjectFactory: (
    pid: number,
  ) => Promise<WindowsJobObjectController | undefined>;
  private windowsJobObject?: WindowsJobObjectController;

  constructor(
    server: ProcessTreeStdioServerParameters,
    options: ProcessTreeStdioClientTransportOptions = {},
  ) {
    super(splitWindowsCommandLine(server));
    this.requestMetaProvider = server.requestMetaProvider;
    this.windowsJobObjectFactory =
      options.windowsJobObjectFactory ?? attachProcessToWindowsJobObject;
  }

  async terminateWindowsJobObject(): Promise<void> {
    const windowsJobObject = this.windowsJobObject;
    this.windowsJobObject = undefined;
    if (!windowsJobObject) return;
    try {
      windowsJobObject.terminate();
    } catch {
      // 继续执行 close 与 taskkill 回退。
    } finally {
      try {
        windowsJobObject.close();
      } catch {
        // 句柄关闭失败不能阻断 SDK pipe 清理。
      }
    }
  }

  override async send(message: JSONRPCMessage): Promise<void> {
    const requestMeta = await this.requestMetaProvider?.();
    await super.send(mergeRequestMeta(message, requestMeta));
  }

  override async start(): Promise<void> {
    const startedAt = Date.now();
    await super.start();
    const child = (this as unknown as { _process?: ChildProcess })._process;
    if (!child) return;
    this.childProcess = child;
    const recordExit = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
      this.lastProcessExit ??= {
        exitCode,
        exitedAt: Date.now(),
        signal,
        startedAt,
      };
    };
    if (child.exitCode !== null || child.signalCode !== null) {
      recordExit(child.exitCode, child.signalCode);
      return;
    }
    child.once("exit", recordExit);

    // staging 曾把 Job Object 接管和退出观测各自合入成两个同名 start()，导致 CLI
    // 构建直接报 Duplicate function implementation；这里合并两个职责，保留 Windows
    // 进程树托管和跨平台退出记录。
    if (process.platform !== "win32" || this.pid == null) return;
    try {
      this.windowsJobObject = await this.windowsJobObjectFactory(this.pid);
    } catch {
      // 原生托管不可用时保留 taskkill 回退，不能让 MCP 建连因可选能力失败。
      this.windowsJobObject = undefined;
    }
  }

  get processExit(): StdioProcessExitInfo | undefined {
    return this.lastProcessExit;
  }

  get processAlive(): boolean {
    return Boolean(
      this.childProcess &&
      this.childProcess.exitCode === null &&
      this.childProcess.signalCode === null,
    );
  }
}

/**
 * Windows 上兼容把整条命令写进 `command` 的配置（如 `uvx mcp-server-time`）。
 *
 * cross-spawn 7.0.x 经 cmd.exe 启动时，空格后面的内容碰巧会成为参数，这类配置一直能用；
 * 7.1 起整串被当作一个程序名，启动报 ENOENT。只拆以裸命令名开头的写法：带路径的命令可能
 * 本身含空格（`C:\Program Files\…`），旧版本也不会拆。其他平台从未支持过这种写法。
 */
export function splitWindowsCommandLine<
  T extends Pick<StdioServerParameters, "args" | "command" | "cwd" | "env">,
>(
  server: T,
  options: { fileExists?: (path: string) => boolean; platform?: NodeJS.Platform } = {},
): T {
  if ((options.platform ?? process.platform) !== "win32") return server;
  const commandLine = server.command.trim();
  const match = /^([^\s"\\/:]+)\s+(\S.*)$/s.exec(commandLine);
  if (!match) return server;

  // 名字本身带空格的程序（`my server.exe`）按原样启动。
  const fileExists = options.fileExists ?? existsSync;
  const directories = [
    server.cwd ?? process.cwd(),
    ...(server.env?.PATH ?? process.env.PATH ?? "").split(win32.delimiter).filter(Boolean),
  ];
  const extensions = ["", ...(process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(win32.delimiter)];
  const isProgram = directories.some((directory) =>
    extensions.some((extension) => fileExists(win32.join(directory, `${commandLine}${extension}`))),
  );
  if (isProgram) return server;

  const [, command, rest] = match;
  const inlineArgs = (rest!.match(/(?:[^\s"]|"[^"]*"?)+/g) ?? []).map((arg) =>
    arg.replaceAll('"', ""),
  );
  return { ...server, args: [...inlineArgs, ...(server.args ?? [])], command: command! };
}

function mergeRequestMeta(
  message: JSONRPCMessage,
  requestMeta: Record<string, unknown> | undefined,
): JSONRPCMessage {
  // JSON-RPC response 没有 method，不得给响应伪造 params。只修改 client 发出的请求与通知。
  if (!("method" in message) || !requestMeta || Object.keys(requestMeta).length === 0) {
    return message;
  }
  const params = isRecord(message.params) ? message.params : {};
  const existingMeta = isRecord(params._meta) ? params._meta : {};
  return {
    ...message,
    params: {
      ...params,
      // 宿主刚解析的官方身份载荷必须覆盖调用方残留值，避免旧凭证继续存活。
      _meta: { ...existingMeta, ...requestMeta },
    },
  } as JSONRPCMessage;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

Object.defineProperty(ProcessTreeStdioClientTransport.prototype, "_dispose", {
  configurable: true,
  async value(this: ProcessTreeStdioClientTransport): Promise<void> {
    const pid = this.pid;
    await this.terminateWindowsJobObject();
    if (typeof pid === "number" && Number.isInteger(pid) && pid > 0) {
      try {
        await terminateMcpStdioProcessTree(pid);
      } catch {
        // SDK 的探测回收本来就是 best effort；仍需继续释放 pipe，避免协商永久卡住。
      }
    }

    if (sdkDispose) {
      await sdkDispose.call(this);
      return;
    }
    await this.close();
  },
});
