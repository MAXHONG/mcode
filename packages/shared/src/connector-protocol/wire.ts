export interface WireText {
  "zh-CN": string;
  "en-US": string;
}

/** 错误放在 JSON-RPC error.data 里；code 取值和 ConnectorIssueCode 相同。 */
export interface WireErrorData {
  code: string;
  detail?: string;
  traceId?: string;
  retryAt?: number;
}

export interface WirePage<T> {
  items: T[];
  /** 还有下一页时给；和 complete 二选一。 */
  nextCursor?: string;
  /** 从头到尾列完了。两个都不给就算没列完。 */
  complete?: true;
}
