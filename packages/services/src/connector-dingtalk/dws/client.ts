import { ConnectorError } from "@mcode/shared";
import type { ConnectorContext } from "../../connectors/driver.js";
import {
  createRequestPacer,
  delay as wait,
  type RequestPriority,
} from "../../connectors/driverKit.js";
import type { DingtalkDriverOptions } from "../contract.js";
import { isObject, type JsonObject, optionalText } from "../shape.js";
import { type DwsCommand, dws } from "./commands.js";
import { DwsHome } from "./home.js";
import { type ProcessOutput, type ProcessRequest, runProcess } from "./process.js";
import {
  classify,
  DwsFailure,
  parseObject,
  readReport,
  readResult,
  stillRejected,
  unreachable,
} from "./report.js";
import { DwsTool } from "./tool.js";

/** dws 每次请求平台自己最多等 30 秒；翻页的命令另外给时间。 */
const DEFAULT_TIMEOUT_MS = 60_000;
/** 读失败后隔多久再试；用户在等的请求不等限流。 */
const RETRY_MS = { throttled: [10_000, 30_000], transient: [1_000, 4_000] } as const;

export interface RunOptions {
  signal: AbortSignal;
  priority: RequestPriority;
  input?: string;
  timeoutMs?: number;
  onStart?: ProcessRequest["onStart"];
  onNotice?: ProcessRequest["onNotice"];
}

type ClientContext = Pick<
  ConnectorContext,
  | "directory"
  | "toolsDirectory"
  | "proxyEnvironment"
  | "appVersion"
  | "fetch"
  | "logger"
  | "now"
  | "signal"
>;

/** 运行 dws 的唯一入口。调用方只能传 commands.ts 里的命令。 */
export class DwsClient {
  readonly home: DwsHome;
  /** 后台读取一次只跑一个；用户在等的单独一条队，不排在长时间的收取后面。钉钉没有公布上限，间隔是推断值。 */
  private readonly lanes = {
    background: createRequestPacer({ concurrency: 1, intervalMs: 300 }),
    interactive: createRequestPacer({ concurrency: 3, intervalMs: 200 }),
  };
  private readonly delay: NonNullable<DingtalkDriverOptions["delay"]>;
  private tool: DwsTool | null = null;
  private installing: Promise<string> | null = null;
  private logTrimmed = false;

  constructor(
    private readonly context: ClientContext,
    private readonly options: DingtalkDriverOptions,
    /** 登录之后每条命令都带上，避免用到别的组织。 */
    private readonly profile: string | null = null,
  ) {
    this.home = new DwsHome(context, options.cli ?? {});
    this.delay = options.delay ?? wait;
  }

  get logger(): ConnectorContext["logger"] {
    return this.context.logger;
  }

  now(): number {
    return this.context.now();
  }

  /** 这台电脑上已经装好了没有。 */
  async installed(): Promise<boolean> {
    return (await this.dwsTool().find()) !== null;
  }

  /** 找到或装好官方工具，返回可执行文件的位置。随 Mcode 更新换了版本时，会话里也会走到这里。 */
  async executable(onProgress?: (ratio: number) => void): Promise<string> {
    this.installing ??= this.dwsTool()
      .install(this.context.signal, onProgress)
      .finally(() => (this.installing = null));
    return this.installing;
  }

  /** 运行一次，不重试，不判断成败。 */
  async run(command: DwsCommand, options: RunOptions): Promise<ProcessOutput> {
    const file = await this.executable();
    const startedAt = this.context.now();
    // 会话关闭时，不管调用方有没有取消，都要结束正在跑的命令。
    const signal = AbortSignal.any([options.signal, this.context.signal]);
    return this.lanes[options.priority].run(options.priority, signal, async () => {
      const launch = await this.launch(command);
      const output = await runProcess({
        file,
        ...launch,
        input: options.input ?? null,
        timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
        signal,
        onStart: options.onStart,
        onNotice: options.onNotice,
      });
      if (output.exitCode !== 0) {
        this.context.logger.info("dingtalk-cli-ended", {
          command: command.name,
          exit: output.exitCode ?? -1,
          timedOut: output.timedOut,
          elapsedMs: this.context.now() - startedAt,
        });
      }
      return output;
    });
  }

  /** 目录、环境和完整参数；事件监听自己管理进程，也用这一份。 */
  async launch(
    command: DwsCommand,
  ): Promise<Pick<ProcessRequest, "args" | "directory" | "environment">> {
    await this.home.prepare();
    await this.home.trimLog(this.logTrimmed ? undefined : 0);
    this.logTrimmed = true;
    return {
      args: [...command.args, ...(this.profile ? ["--profile", this.profile] : [])],
      directory: this.home.directory,
      environment: await this.home.environment(),
    };
  }

  /** 只读的命令：返回 JSON，限流和暂时的故障等一会儿再试。不能用于发送。 */
  async read(command: DwsCommand, options: RunOptions): Promise<JsonObject> {
    const attempts = { throttled: 0, transient: 0 };
    let verified = false;
    while (true) {
      try {
        return readResult(await this.run(command, options), this.context.now());
      } catch (error) {
        if (!(error instanceof DwsFailure)) throw error;
        this.context.logger.warn("dingtalk-cli-failed", {
          command: command.name,
          code: error.code,
          ...error.fields,
        });
        const { kind } = error;
        if (kind === "unauthorized") {
          // 登录是好的：核实时可能刚换过令牌，再试一次。
          await this.confirmSignedIn(options);
          if (verified) throw stillRejected(error);
          verified = true;
          continue;
        }
        if (kind !== "throttled" && kind !== "transient") throw error;
        if (kind === "throttled" && options.priority === "interactive") throw error;
        const pause = RETRY_MS[kind][attempts[kind]++];
        if (pause === undefined) throw error;
        await this.delay(pause, options.signal);
      }
    }
  }

  /**
   * 业务命令说登录有问题时不可靠：没登录、换令牌失败和断网看起来一样。以 auth status 为准，它会顺便
   * 换掉快到期的令牌：登录还在就正常返回；确定失效才抛 unauthorized；换令牌时连不上或者平台暂时
   * 出错，不能让用户重新登录。
   */
  async confirmSignedIn(options: Pick<RunOptions, "signal" | "priority">): Promise<void> {
    const { signal, priority } = options;
    const output = await this.run(dws.authStatus(), { signal, priority });
    const status = parseObject(output.stdout);
    const report = readReport(output, status);
    if (typeof status?.authenticated !== "boolean") throw classify(report, this.context.now());
    if (status.authenticated) return;
    const reason = optionalText(status, "reason") ?? "signed_out";
    const message = optionalText(status, "message") ?? "";
    const refused = /HTTP 40[013]\b|invalidParameter\.authCode\.notFound|was rejected/u.test(
      message,
    );
    if (reason === "token_refresh_failed" && !refused) {
      const code = unreachable(message) ? "offline" : "platform-failed";
      throw new DwsFailure(code, "transient", { ...report, reason });
    }
    if (/^local_state_|^keychain_unavailable$/u.test(reason))
      throw new ConnectorError("credential-unavailable");
    throw new DwsFailure("permission-missing", "unauthorized", { ...report, reason, message });
  }

  /** 退出登录用：不受会话取消的影响，自己限时，失败不影响调用方。 */
  async finish(command: DwsCommand, timeoutMs: number): Promise<boolean> {
    try {
      const file = await this.dwsTool().find();
      if (!file) return false;
      const output = await runProcess({
        file,
        ...(await this.launch(command)),
        input: null,
        timeoutMs,
        signal: new AbortController().signal,
      });
      return output.exitCode === 0;
    } catch {
      return false;
    }
  }

  private dwsTool(): DwsTool {
    const { fetch, toolsDirectory } = this.context;
    this.tool ??= DwsTool.for({ toolsDirectory, fetch, npmOrigin: this.options.cli?.npmOrigin });
    return this.tool;
  }
}

/** dws 的读取结果大多放在 result 里。 */
export function resultOf(body: JsonObject): JsonObject {
  if (!isObject(body.result)) throw new ConnectorError("platform-changed");
  return body.result;
}
