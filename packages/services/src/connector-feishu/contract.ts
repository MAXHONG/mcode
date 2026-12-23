/** connector-feishu 对外契约：只有一个驱动；接口地址只允许测试替换。 */
export interface FeishuDriverOptions {
  /** 默认 https://accounts.feishu.cn。 */
  accountsOrigin?: string;
  /** 默认 https://open.feishu.cn。 */
  openOrigin?: string;
  /** 重试、限速和登录轮询的等待；测试用来缩短时间。 */
  delay?: (ms: number, signal: AbortSignal) => Promise<void>;
}
