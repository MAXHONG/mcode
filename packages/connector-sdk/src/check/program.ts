import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import {
  CONNECTOR_PROTOCOL_VERSION,
  type HostToConnector,
  type InitializeParams,
} from "@mcode/shared/connector-protocol";
import { ConnectorError } from "../connectorError.js";
import { LineSplitter } from "../runtime/lines.js";
import { MAX_LINE_BYTES, Peer } from "../runtime/peer.js";
import { t } from "./language.js";
import type { Redactor } from "./redactor.js";
import { CheckFailure, type Report } from "./report.js";

/** 和 Mcode 的时限相同。 */
const INITIALIZE_MS = 15_000;
export const CALL_MS = 120_000;
const EXIT_MS = 1_500;

/**
 * 在连接器之前运行，和 packages/services/src/connector-plugins/runtime/childProcess.ts 保持一致：
 * 给别的进程发信号、打开原生绑定都会失败。Mcode 还会替连接器处理标准输入关闭，这里故意不加，
 * 好检查连接器自己会不会退出；接管 SIGUSR1 只有 Electron 需要。
 */
const BOOTSTRAP = `for (const name of ["kill", "_kill", "_debugProcess", "_debugEnd", "_linkedBinding"]) delete process[name];`;

export interface HostHandlers {
  request(method: string, params: object, signal: AbortSignal): Promise<unknown>;
  notification(method: string, params: object): void;
}

export interface LaunchOptions {
  root: string;
  main: string;
  connectorId: string;
  mode: InitializeParams["mode"];
  directory: string;
}

/** 按 Mcode 的方式运行连接器：同样的权限限制、内存上限和从零构造的环境变量。 */
export class ConnectorProgram {
  /** 不是协议消息的输出。Mcode 见到就会结束这个程序。 */
  readonly invalidOutput: string[] = [];
  /** 密码或令牌出现在日志、标准错误或错误信息里。 */
  readonly leaks = new Set<string>();
  private readonly child: ChildProcess;
  private readonly peer: Peer;
  private readonly exited: Promise<string>;

  constructor(
    options: LaunchOptions,
    handlers: HostHandlers,
    private readonly redactor: Redactor,
    report: Report,
  ) {
    const { root, main, directory } = options;
    if ([root, directory].some((path) => path.includes("*")))
      throw new CheckFailure([
        t(
          "路径里不能有星号：权限参数把它当通配符",
          "the path must not contain *: Node treats it as a wildcard",
        ),
      ]);
    this.child = spawn(
      process.execPath,
      [
        "--permission",
        `--allow-fs-read=${root}`,
        `--allow-fs-read=${directory}`,
        `--allow-fs-write=${directory}`,
        ...NETWORK_FLAGS,
        "--no-experimental-sqlite",
        "--disable-sigusr1",
        "--max-old-space-size=256",
        `--import=data:text/javascript,${encodeURIComponent(BOOTSTRAP)}`,
        join(root, main),
      ],
      { cwd: directory, env: environment(directory), stdio: ["pipe", "pipe", "pipe"] },
    );
    this.peer = new Peer((line) => void this.child.stdin?.write(`${line}\n`), {
      onRequest: (method, params, signal) => handlers.request(method, params, signal),
      onNotification: (method, params) => {
        if (method === "log" && redactor.found(JSON.stringify(params)))
          this.leaks.add(t("日志", "the log"));
        handlers.notification(method, params);
      },
      onInvalid: (reason) => this.invalidOutput.push(reason),
    });
    const lines = new LineSplitter(
      MAX_LINE_BYTES,
      (line) => this.peer.receive(line),
      () => this.invalidOutput.push(t("一行超过 8 MB", "a line is longer than 8 MB")),
    );
    this.child.stdout?.on("data", (chunk: Buffer) => lines.push(chunk));
    // 程序已经退出时写不进去，由 exit 统一处理。
    this.child.stdin?.on("error", () => undefined);
    createInterface({ input: this.child.stderr as Readable }).on("line", (line) => {
      if (redactor.found(line)) this.leaks.add(t("标准错误", "stderr"));
      report.output(line);
    });
    this.exited = new Promise((resolve) => {
      this.child.once("error", (error) => resolve(error.message));
      this.child.once("close", (code, signal) => resolve(signal ?? String(code)));
    });
    void this.exited.then((status) =>
      this.peer.close(
        new CheckFailure([t(`程序退出了（${status}）`, `the program exited (${status})`)]),
      ),
    );
  }

  async initialize(options: LaunchOptions, appVersion: string): Promise<void> {
    const { connectorId, mode, directory } = options;
    const params = {
      protocolVersion: CONNECTOR_PROTOCOL_VERSION,
      connectorId,
      appVersion,
      mode,
      directory,
    };
    const { protocolVersion } = await this.call("initialize", params, INITIALIZE_MS);
    if (protocolVersion !== CONNECTOR_PROTOCOL_VERSION)
      throw new CheckFailure([
        `initialize.protocolVersion: ${t(`应为 ${CONNECTOR_PROTOCOL_VERSION}`, `expected ${CONNECTOR_PROTOCOL_VERSION}`)}`,
      ]);
  }

  /** 结果还没有核对，调用方要用 wireShapes 检查一遍。 */
  async call<M extends keyof HostToConnector>(
    method: M,
    params: Parameters<HostToConnector[M]>[0],
    timeoutMs: number = CALL_MS,
    signal?: AbortSignal,
  ): Promise<ReturnType<HostToConnector[M]>> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const stop = signal ? AbortSignal.any([timeout, signal]) : timeout;
    try {
      const result: unknown = await this.peer.request(method, params, stop);
      if (typeof result === "object" && result !== null)
        return result as ReturnType<HostToConnector[M]>;
      throw new CheckFailure([`${method}: ${t("结果应为对象", "the result must be an object")}`]);
    } catch (error) {
      if (timeout.aborted)
        throw new CheckFailure([
          t(
            `${method} 等了 ${timeoutMs / 1_000} 秒没有结果`,
            `${method} gave no answer in ${timeoutMs / 1_000} s`,
          ),
        ]);
      if (error instanceof ConnectorError && this.redactor.found(JSON.stringify(error.toWire())))
        this.leaks.add(t("错误信息", "an error"));
      throw error;
    }
  }

  /** 发出请求后马上取消，返回对方的回应码。 */
  async callThenCancel(method: "documents/list", params: object): Promise<void> {
    const controller = new AbortController();
    const answer = this.peer.request(method, params, controller.signal);
    controller.abort(new ConnectorError("interrupted"));
    await answer.catch(() => undefined);
    // 取消之后还能马上回应别的请求，说明没有卡住。
    await this.call("ping", {}, EXIT_MS);
  }

  /** 请它退出，或者只关闭标准输入。超过 Mcode 等的时间算失败。 */
  async stop(how: "shutdown" | "stdin"): Promise<void> {
    if (how === "shutdown") await this.call("shutdown", {}, EXIT_MS);
    else this.child.stdin?.end();
    const timer = AbortSignal.timeout(EXIT_MS);
    const status = await Promise.race([this.exited, once(timer, "abort").then(() => null)]);
    if (status !== null) return;
    this.kill();
    throw new CheckFailure([
      how === "shutdown"
        ? t("回应了 shutdown，但 1.5 秒内没有退出", "answered shutdown but did not exit in 1.5 s")
        : t(
            "标准输入关闭后没有退出，会留下没人管的进程",
            "did not exit after stdin closed; it would be left running",
          ),
    ]);
  }

  kill(): void {
    this.child.kill("SIGKILL");
  }
}

/** Node 25 起 --permission 默认也禁止联网；Mcode 自带的版本没有这项限制，这里要放开。 */
const NETWORK_FLAGS = process.allowedNodeEnvironmentFlags.has("--allow-net") ? ["--allow-net"] : [];

const LOCALE_VARIABLES = ["LANG", "LC_ALL", "LC_CTYPE"];
const PROXY_VARIABLES = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
];

/** 环境变量从零构造，只有语言、临时目录、代理和证书。 */
function environment(directory: string): Record<string, string> {
  const temporary = mkdtempSync(join(directory, "tmp-"));
  const env: Record<string, string> = {
    HOME: directory,
    USERPROFILE: directory,
    TMPDIR: temporary,
    TEMP: temporary,
    TMP: temporary,
  };
  const network = [...PROXY_VARIABLES, "NO_PROXY", "no_proxy", "NODE_EXTRA_CA_CERTS"];
  for (const key of [...LOCALE_VARIABLES, ...network]) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  // 没有它，Node 的 fetch 不走代理。
  if (PROXY_VARIABLES.some((key) => env[key])) env.NODE_USE_ENV_PROXY = "1";
  return env;
}
