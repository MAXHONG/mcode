/** connector-dingtalk 对外契约：只有一个驱动；接口地址只允许测试替换。 */
export interface DingtalkDriverOptions {
  /** 钉钉官方 MCP 服务的地址，默认 https://mcp-gw.dingtalk.com。 */
  mcpOrigin?: string;
  /** 重试和限速的等待；测试用来缩短时间。 */
  delay?: (ms: number, signal: AbortSignal) => Promise<void>;
}
