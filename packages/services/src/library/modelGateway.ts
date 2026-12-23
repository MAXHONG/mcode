import { mkdir } from "node:fs/promises";
import {
  isBuiltinModelProviderId,
  isStartPlanModelProviderId,
  LIBRARY_QUERY_SOURCES,
  LibraryError,
  resolveModelProviderFamilyIdByProviderId,
  type LibraryIssueCode,
  type LibraryModelRef,
  type LibrarySettings,
  type ModelSelection,
} from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { IMcodeAgentService } from "#src/mcode-agent/mcodeAgent.js";
import type { IModelSelectionService } from "#src/model-provider/providerFacadeServices.js";
import type { LibraryModelGateway, LibraryModelInfo, LibraryModelRequest } from "./catalog.js";

interface LibraryModelGatewayDeps {
  agent: Pick<IMcodeAgentService, "generateWorkspaceText">;
  models: Pick<IModelSelectionService, "getView">;
  readSettings(): Promise<LibrarySettings>;
  /** 专用空目录：与任何会话同路径时，CLI 会借用那个会话并把请求全文写进它的事件流。 */
  workspaceDir: string;
  logger: ServiceLogger;
}

interface ResolvedModel {
  info: LibraryModelInfo;
  selection: ModelSelection;
}

/** 协议超时必须晚于自己的截止时间：它先触发会回收与其他对话共用的 CLI 进程。 */
const PROTOCOL_TIMEOUT_MARGIN_MS = 30_000;

/** CLI 放在 data.code 里的稳定错误码；没有列出的按 model-failed 处理。 */
const ISSUE_BY_MODEL_ERROR: ReadonlyMap<unknown, LibraryIssueCode> = new Map([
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

export function createLibraryModelGateway(deps: LibraryModelGatewayDeps): LibraryModelGateway {
  async function resolveModel(purpose: LibraryModelRequest["purpose"]): Promise<ResolvedModel> {
    const settings = await deps.readSettings();
    const chosen =
      purpose === "answer" ? (settings.answerModel ?? settings.readerModel) : settings.readerModel;
    if (!chosen) throw new LibraryError("model-not-selected");

    // 一次取视图：候选模型和账号改写来自同一份快照，中途切换账号不会拼出两边都没有的组合。
    const view = await deps.models.getView({
      selection: { providerId: chosen.providerId, modelId: chosen.modelId },
    });
    const effective = view.effectiveSelection;
    if (!effective || !isAllowedRewrite(chosen, effective)) {
      throw new LibraryError("model-unavailable");
    }
    const config = view.providers
      .find((provider) => provider.providerId === effective.providerId)
      ?.models.find((model) => model.modelId === effective.modelId)?.config;
    // 档位从低到高排列；整理和查资料用最低档。没有档位的模型 CLI 会直接拒绝。
    const reasoningLevel = config?.optionSpecs.reasoningLevel.values[0];
    if (!config || !reasoningLevel) {
      throw new LibraryError("model-unavailable");
    }
    const ref = { providerId: effective.providerId, modelId: effective.modelId };
    return {
      info: {
        ref,
        contextWindow: config.properties.contextWindow,
        maxOutputTokens: config.optionSpecs.maxOutputTokens.max,
        supportsToolCall: config.properties.supportsToolCall,
      },
      selection: { ...ref, options: { reasoningLevel } },
    };
  }

  return {
    async describe(purpose) {
      return (await resolveModel(purpose)).info;
    },

    async generate(request) {
      request.signal.throwIfAborted();
      const { info, selection } = await resolveModel(request.purpose);
      // 授权在每次请求前重读，工具能力可能随模型一起变了。
      if (request.tools?.length && !info.supportsToolCall) throw new LibraryError("model-no-tools");

      // 数据目录可能在两次请求之间更换，这里只取一次。
      const { workspaceDir } = deps;
      const deadline = AbortSignal.timeout(request.timeoutMs);
      const signal = AbortSignal.any([request.signal, deadline]);
      const startedAt = Date.now();
      try {
        await mkdir(workspaceDir, { recursive: true });
        const result = await untilAborted(
          deps.agent.generateWorkspaceText({
            workspacePath: workspaceDir,
            selection,
            messages: request.messages,
            ...(request.tools?.length ? { tools: request.tools } : {}),
            querySource: LIBRARY_QUERY_SOURCES[request.purpose],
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
        const code = deadline.aborted ? "model-timeout" : issueOf(error);
        deps.logger.warn(undefined, "资料库模型请求失败", {
          purpose: request.purpose,
          code,
          durationMs: Date.now() - startedAt,
        });
        throw new LibraryError(code);
      }
    },
  };
}

/**
 * 用户选中的模型才允许看公司资料。解析时唯一可以接受的改写，是同一家的付费套餐换成当前账号的
 * 连接（个人版与团队版）；换到另一家或换成另一个模型都不算用户同意过。
 */
function isAllowedRewrite(chosen: LibraryModelRef, effective: LibraryModelRef): boolean {
  if (effective.modelId !== chosen.modelId) return false;
  if (effective.providerId === chosen.providerId) return true;
  return (
    isPaidPlan(chosen.providerId) &&
    isPaidPlan(effective.providerId) &&
    resolveModelProviderFamilyIdByProviderId(chosen.providerId) ===
      resolveModelProviderFamilyIdByProviderId(effective.providerId)
  );
}

function isPaidPlan(providerId: string): boolean {
  return isBuiltinModelProviderId(providerId) && !isStartPlanModelProviderId(providerId);
}

/** 拉起 CLI 进程的阶段不响应 signal；取消和截止时间不能等它。 */
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

function issueOf(error: unknown): LibraryIssueCode {
  const { name, data } = (error ?? {}) as { name?: unknown; data?: { code?: unknown } | null };
  if (name === "McodeProtocolRequestTimeoutError") return "model-timeout";
  return ISSUE_BY_MODEL_ERROR.get(data?.code) ?? "model-failed";
}
