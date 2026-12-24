import { mkdir } from "node:fs/promises";
import { isSameProviderModel, type ModelSelection, type PrivateQuerySource } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { IMcodeAgentService } from "#src/mcode-agent/mcodeAgent.js";
import type { IModelSelectionService } from "#src/model-provider/providerFacadeServices.js";
import { untilAborted } from "./abort.js";
import type {
  PrivateModelGateway,
  PrivateModelInfo,
  PrivateModelIssueCode,
  PrivateModelRef,
  PrivateModelThinking,
} from "./contract.js";

export interface PrivateModelGatewayOptions<Purpose extends string> {
  agent: Pick<IMcodeAgentService, "generateWorkspaceText">;
  models: Pick<IModelSelectionService, "getView">;
  /** 用户现在允许的模型；每次请求前都会调用，不能返回缓存。null 表示不能发送。 */
  chosen(purpose: Purpose): Promise<PrivateModelRef | null>;
  querySources: Readonly<Record<Purpose, PrivateQuerySource>>;
  /** 专用空目录：与任何会话同路径时，CLI 会借用那个会话并把请求全文写进它的事件流。 */
  workspaceDir(): string;
  /** 换成调用方自己的错误；只给错误码，不能带厂商返回的原文。 */
  failure(code: PrivateModelIssueCode): Error;
  logger: ServiceLogger;
}

interface ResolvedModel {
  /** 用户选的；实际使用的连接可能因账号不同而换过。 */
  chosen: PrivateModelRef;
  info: PrivateModelInfo;
  selection: ModelSelection;
}

interface ActiveRequest<Purpose> {
  purpose: Purpose;
  /** 还没有读完授权时为 null。 */
  chosen: PrivateModelRef | null;
  /** 读授权期间用户又改了设置：以这个为准。 */
  changedTo?: PrivateModelRef | null;
  revoked: AbortController;
}

/** 协议超时必须晚于自己的截止时间：它先触发会回收与其他对话共用的 CLI 进程。 */
const PROTOCOL_TIMEOUT_MARGIN_MS = 30_000;

/** CLI 放在 data.code 里的稳定错误码；没有列出的按 model-failed 处理。 */
const ISSUE_BY_MODEL_ERROR: ReadonlyMap<unknown, PrivateModelIssueCode> = new Map([
  ["model_context_exceeded", "too-long"],
  ["model_rate_limited", "model-rate-limited"],
  ["model_request_timeout", "model-timeout"],
  ["model_request_auth_missing", "model-auth"],
  ["provider_not_configured", "model-auth"],
  ["invalid_model_selection", "model-unavailable"],
  ["model_config_missing", "model-unavailable"],
  ["provider_not_found", "model-unavailable"],
  ["model_not_found", "model-unavailable"],
]);

export function createPrivateModelGateway<Purpose extends string>(
  options: PrivateModelGatewayOptions<Purpose>,
): PrivateModelGateway<Purpose> {
  const { failure } = options;
  const active = new Set<ActiveRequest<Purpose>>();

  async function resolveModel(
    purpose: Purpose,
    thinking: PrivateModelThinking = "least",
  ): Promise<ResolvedModel> {
    const chosen = await options.chosen(purpose);
    if (!chosen) throw failure("model-not-selected");

    // 一次取视图：候选模型和账号改写来自同一份快照，中途切换账号不会拼出两边都没有的组合。
    const view = await options.models.getView({
      selection: { providerId: chosen.providerId, modelId: chosen.modelId },
    });
    const effective = view.effectiveSelection;
    if (!effective || !isSameProviderModel(chosen, effective)) throw failure("model-unavailable");
    const config = view.providers
      .find((provider) => provider.providerId === effective.providerId)
      ?.models.find((model) => model.modelId === effective.modelId)?.config;
    // 档位从低到高排列。没有档位的模型 CLI 会直接拒绝。
    const levels = config?.optionSpecs.reasoningLevel.values ?? [];
    const reasoningLevel = levels[thinking === "middle" ? Math.floor(levels.length / 2) : 0];
    if (!config || !reasoningLevel) throw failure("model-unavailable");
    const ref = { providerId: effective.providerId, modelId: effective.modelId };
    return {
      chosen,
      info: {
        ref,
        contextWindow: config.properties.contextWindow,
        maxOutputTokens: config.optionSpecs.maxOutputTokens.max,
        supportsToolCall: config.properties.supportsToolCall,
      },
      selection: { ...ref, options: { reasoningLevel } },
    };
  }

  /** 授权在每次请求前重读，工具能力可能随模型一起变了。 */
  async function admit(
    entry: ActiveRequest<Purpose>,
    needsTools: boolean,
    thinking: PrivateModelThinking | undefined,
  ): Promise<ResolvedModel> {
    const resolved = await resolveModel(entry.purpose, thinking);
    if (needsTools && !resolved.info.supportsToolCall) throw failure("model-no-tools");
    const { changedTo } = entry;
    if (changedTo !== undefined && !isSameModel(changedTo, resolved.chosen))
      throw failure(revokedCode(changedTo));
    entry.chosen = resolved.chosen;
    return resolved;
  }

  return {
    async describe(purpose) {
      return (await resolveModel(purpose)).info;
    },

    async generate(request) {
      request.signal.throwIfAborted();
      const entry: ActiveRequest<Purpose> = {
        purpose: request.purpose,
        chosen: null,
        revoked: new AbortController(),
      };
      active.add(entry);
      try {
        const { info, selection } = await admit(
          entry,
          Boolean(request.tools?.length),
          request.thinking,
        );
        const deadline = AbortSignal.timeout(request.timeoutMs);
        const signal = AbortSignal.any([request.signal, deadline, entry.revoked.signal]);
        const startedAt = Date.now();
        try {
          // 数据目录可能在两次请求之间更换，这里只取一次。
          const workspaceDir = options.workspaceDir();
          await mkdir(workspaceDir, { recursive: true });
          signal.throwIfAborted();
          const result = await untilAborted(
            options.agent.generateWorkspaceText({
              workspacePath: workspaceDir,
              selection,
              messages: request.messages,
              ...(request.tools?.length ? { tools: request.tools } : {}),
              querySource: options.querySources[request.purpose],
              maxOutputTokens: Math.min(request.maxOutputTokens, info.maxOutputTokens),
              signal,
              requestTimeoutMs: request.timeoutMs + PROTOCOL_TIMEOUT_MARGIN_MS,
            }),
            signal,
          );
          return {
            text: result.text,
            toolCalls: result.toolCalls,
            reasoning: result.reasoning,
            finishReason: result.finishReason,
            model: info.ref,
          };
        } catch (error) {
          request.signal.throwIfAborted();
          const code = entry.revoked.signal.aborted
            ? (entry.revoked.signal.reason as PrivateModelIssueCode)
            : deadline.aborted
              ? "model-timeout"
              : issueOf(error);
          options.logger.warn(undefined, "模型请求失败", {
            purpose: request.purpose,
            code,
            durationMs: Date.now() - startedAt,
          });
          throw failure(code);
        }
      } finally {
        active.delete(entry);
      }
    },

    revoke(chosen) {
      for (const entry of active) {
        const next = chosen(entry.purpose);
        if (!entry.chosen) entry.changedTo = next;
        else if (!isSameModel(next, entry.chosen)) entry.revoked.abort(revokedCode(next));
      }
    },
  };
}

function isSameModel(a: PrivateModelRef | null, b: PrivateModelRef): boolean {
  return a?.providerId === b.providerId && a.modelId === b.modelId;
}

/** 换成了别的模型时可以重试，由新模型接着做。 */
function revokedCode(next: PrivateModelRef | null): PrivateModelIssueCode {
  return next ? "model-failed" : "model-not-selected";
}

function issueOf(error: unknown): PrivateModelIssueCode {
  const { name, data } = (error ?? {}) as {
    name?: unknown;
    data?: { code?: unknown; balanceExhausted?: unknown } | null;
  };
  if (name === "McodeProtocolRequestTimeoutError") return "model-timeout";
  if (data?.balanceExhausted === true) return "model-no-balance";
  return ISSUE_BY_MODEL_ERROR.get(data?.code) ?? "model-failed";
}
