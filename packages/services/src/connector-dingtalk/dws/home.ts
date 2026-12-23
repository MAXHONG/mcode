import { chmod, mkdir, rm, stat, truncate, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { ConnectorContext } from "../../connectors/driver.js";
import type { DingtalkCliOptions } from "../contract.js";

/** 日志里正文是打码的，但留着会话和消息的编号；dws 没有关掉它的办法，长到这么大就清空。 */
const LOG_LIMIT_BYTES = 256 * 1024;

type HomeContext = Pick<ConnectorContext, "directory" | "appVersion" | "proxyEnvironment">;

/** 一个账号的 dws 本机目录和运行环境。目录会在登录成功后整个改名，因此路径每次现算。 */
export class DwsHome {
  constructor(
    private readonly context: HomeContext,
    private readonly options: DingtalkCliOptions,
  ) {}

  get directory(): string {
    return this.context.directory;
  }

  private get config(): string {
    return join(this.directory, "config");
  }

  private get log(): string {
    return join(this.config, "logs", "dws.log");
  }

  /** 每次启动前调用。凭证只用文件权限保护，目录必须只有本人能进。 */
  async prepare(): Promise<void> {
    for (const path of [this.directory, this.config, this.keychain, this.userHome]) {
      await mkdir(path, { recursive: true, mode: 0o700 });
      await chmod(path, 0o700);
    }
    // 这个文件能把令牌和全部请求改发到别的地址，正式使用时不该存在。
    const override = join(this.config, "mcp_url");
    if (this.options.gatewayUrl) await writeFile(override, this.options.gatewayUrl);
    else await rm(override, { force: true });
  }

  async trimLog(limit = LOG_LIMIT_BYTES): Promise<void> {
    const file = await stat(this.log).catch(() => null);
    if (file && file.size > limit) await truncate(this.log).catch(() => undefined);
  }

  async discard(): Promise<void> {
    await rm(this.directory, { recursive: true, force: true, maxRetries: 3 });
  }

  /**
   * 从零构造，不继承 Mcode 的环境：dws 会按父进程的变量猜宿主是哪个产品，也认得几个能改接口地址的变量。
   */
  async environment(): Promise<Record<string, string>> {
    return {
      ...systemEnvironment(this.userHome),
      ...networkEnvironment(await this.context.proxyEnvironment()),
      DWS_CONFIG_DIR: this.config,
      DWS_KEYCHAIN_DIR: this.keychain,
      // 不用系统钥匙串：macOS 上会和用户自己安装的 dws 共用同一个密钥，互相影响。
      DWS_DISABLE_KEYCHAIN: "1",
      // 登录提示只有文字，按中文解析。
      DWS_LANG: "zh",
      // 审计文件里有姓名和公司名。
      DWS_AUDIT: "0",
      DO_NOT_TRACK: "1",
      DWS_NO_UPDATE_CHECK: "1",
      DINGTALK_DWS_AGENTCODE: "mcode",
      DWS_AGENT_PRODUCT: "mcode",
      DWS_AGENT_VER: this.context.appVersion,
      ...this.options.environment,
    };
  }

  private get keychain(): string {
    return join(this.directory, "keychain");
  }

  private get userHome(): string {
    return join(this.directory, "home");
  }
}

function systemEnvironment(home: string): Record<string, string> {
  if (process.platform !== "win32")
    return { HOME: home, PATH: "/usr/bin:/bin", LANG: "C.UTF-8", LC_ALL: "C.UTF-8" };
  const root = process.env.SystemRoot ?? "C:\\Windows";
  return {
    SystemRoot: root,
    SystemDrive: process.env.SystemDrive ?? "C:",
    PATH: `${root}\\System32;${root}`,
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    TEMP: home,
    TMP: home,
  };
}

/**
 * 只带代理和证书，别的变量不往下传。dws 只认绝对路径的 PEM 证书。
 * 订阅实时推送的那部分不看 DWS_CA_BUNDLE，只看 Go 自己的 SSL_CERT_FILE（Linux；别的系统用系统证书）。
 */
function networkEnvironment(settings: Record<string, string>): Record<string, string> {
  const picked: Record<string, string> = {};
  for (const name of ["HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY"]) {
    const value = settings[name];
    if (value) picked[name] = value;
  }
  const certificate = settings.NODE_EXTRA_CA_CERTS;
  if (certificate && isAbsolute(certificate)) {
    picked.DWS_CA_BUNDLE = certificate;
    picked.SSL_CERT_FILE = certificate;
  }
  return picked;
}
