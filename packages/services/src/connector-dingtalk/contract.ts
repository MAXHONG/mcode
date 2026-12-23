/** connector-dingtalk 对外契约：只有一个驱动；下面的选项只给测试用，正式使用时都不传。 */
export interface DingtalkDriverOptions {
  /** 钉钉官方 MCP 服务的地址，默认 https://mcp-gw.dingtalk.com。 */
  mcpOrigin?: string;
  /** 重试和限速的等待；测试用来缩短时间。 */
  delay?: (ms: number, signal: AbortSignal) => Promise<void>;
  /** 收发消息用的官方命令行工具 dws。 */
  cli?: DingtalkCliOptions;
}

export interface DingtalkCliOptions {
  /** 下载 dws 的 npm 源，默认官方源。校验值写死，换源也只能装上同一个文件。 */
  npmOrigin?: string;
  /** 让 dws 把全部请求发到这个地址。 */
  gatewayUrl?: string;
  /** 加在启动环境最后的变量。 */
  environment?: Readonly<Record<string, string>>;
}
