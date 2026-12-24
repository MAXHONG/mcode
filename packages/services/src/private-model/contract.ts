import type {
  McodeWorkspaceGenerateTextResult,
  McodeWorkspaceModelMessage,
  McodeWorkspaceModelTool,
} from "@mcode/shared";

/**
 * 不属于任何会话的模型请求：资料库和收件箱各自创建一个，各自决定用户允许哪个模型。
 * 每次请求前都重新读授权并解析模型；没有指定模型时不发出任何请求。
 */
export interface PrivateModelGateway<Purpose extends string> {
  describe(purpose: Purpose): Promise<PrivateModelInfo>;
  /** 失败时抛 options.failure 给出的错误，不附带厂商返回的原文；调用方自己取消的原样抛出。 */
  generate(request: PrivateModelRequest<Purpose>): Promise<PrivateModelResponse>;
  /** 用户改了授权：停下还在发给已收回的模型的请求。 */
  revoke(chosen: (purpose: Purpose) => PrivateModelRef | null): void;
}

export interface PrivateModelRef {
  providerId: string;
  modelId: string;
}

export interface PrivateModelInfo {
  ref: PrivateModelRef;
  contextWindow: number;
  maxOutputTokens: number;
  supportsToolCall: boolean;
}

export interface PrivateModelRequest<Purpose extends string> {
  purpose: Purpose;
  messages: McodeWorkspaceModelMessage[];
  tools?: McodeWorkspaceModelTool[];
  maxOutputTokens: number;
  timeoutMs: number;
  signal: AbortSignal;
  /** 思考档位；不给就用最低档。middle 用在要自己安排步骤的请求。 */
  thinking?: PrivateModelThinking;
}

/** 各个模型的档位名称和数量都不一样，这里只说大致的深浅。 */
export type PrivateModelThinking = "least" | "middle";

/** toolCalls 和 reasoning 要原样放进下一次请求的 assistant 消息，部分思考模型缺了会拒绝请求。 */
export type PrivateModelResponse = Pick<
  McodeWorkspaceGenerateTextResult,
  "text" | "toolCalls" | "reasoning" | "finishReason"
> & { model: PrivateModelRef };

export type PrivateModelIssueCode =
  | "model-not-selected"
  | "model-unavailable"
  | "model-no-tools"
  | "model-auth"
  | "model-rate-limited"
  /** 欠费、套餐或额度用完：充值或换模型才有用，不要自动重试。 */
  | "model-no-balance"
  | "model-timeout"
  | "model-failed"
  | "too-long";
