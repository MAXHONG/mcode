import { mkdir } from "node:fs/promises";
import {
  isSameProviderModel,
  LIBRARY_QUERY_SOURCES,
  LibraryError,
  type LibraryIssueCode,
  type LibraryModelRef,
  type LibrarySettings,
  type ModelSelection,
} from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { IMcodeAgentService } from "#src/mcode-agent/mcodeAgent.js";
import type { IModelSelectionService } from "#src/model-provider/providerFacadeServices.js";
import { untilAborted } from "./abort.js";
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
  /** 用户在设置里选的；实际使用的连接可能因账号不同而换过。 */
  chosen: LibraryModelRef;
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

interface ActiveRequest {
  purpose: LibraryModelRequest["purpose"];
  chosen: LibraryModelRef;
  revoked: AbortController;
}

export function createLibraryModelGateway(deps: LibraryModelGatewayDeps): LibraryModelGateway {
  const active = new Set<ActiveRequest>();

  async function resolveModel(purpose: LibraryModelRequest["purpose"]): Promise<ResolvedModel> {
    const chosen = chosenModel(await deps.readSettings(), purpose);
    if (!chosen) throw new LibraryError("model-not-selected");

    // 一次取视图：候选模型和账号改写来自同一份快照，中途切换账号不会拼出两边都没有的组合。
    const view = await deps.models.getView({
      selection: { providerId: chosen.providerId, modelId: chosen.modelId },
    });
    const effective = view.effectiveSelection;
    if (!effective || !isSameProviderModel(chosen, effective)) {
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

  return {
    async describe(purpose) {
      return (await resolveModel(purpose)).info;
    },

    async generate(request) {
      request.signal.throwIfAborted();
      const { chosen, info, selection } = await resolveModel(request.purpose);
      // 授权在每次请求前重读，工具能力可能随模型一起变了。
      if (request.tools?.length && !info.supportsToolCall) throw new LibraryError("model-no-tools");

      // 数据目录可能在两次请求之间更换，这里只取一次。
      const { workspaceDir } = deps;
      const deadline = AbortSignal.timeout(request.timeoutMs);
      const entry = { purpose: request.purpose, chosen, revoked: new AbortController() };
      const signal = AbortSignal.any([request.signal, deadline, entry.revoked.signal]);
      active.add(entry);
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
        const code = entry.revoked.signal.aborted
          ? issueOf(entry.revoked.signal.reason)
          : deadline.aborted
            ? "model-timeout"
            : issueOf(error);
        deps.logger.warn(undefined, "资料库模型请求失败", {
          purpose: request.purpose,
          code,
          durationMs: Date.now() - startedAt,
        });
        throw new LibraryError(code);
      } finally {
        active.delete(entry);
      }
    },

    revoke(settings) {
      for (const { purpose, chosen, revoked } of active) {
        const next = chosenModel(settings, purpose);
        if (next?.providerId === chosen.providerId && next.modelId === chosen.modelId) continue;
        revoked.abort(new LibraryError(next ? "model-failed" : "model-not-selected"));
      }
    },
  };
}

function chosenModel(
  settings: LibrarySettings,
  purpose: LibraryModelRequest["purpose"],
): LibraryModelRef | null {
  return purpose === "answer"
    ? (settings.answerModel ?? settings.readerModel)
    : settings.readerModel;
}

function issueOf(error: unknown): LibraryIssueCode {
  if (error instanceof LibraryError) return error.code;
  const { name, data } = (error ?? {}) as { name?: unknown; data?: { code?: unknown } | null };
  if (name === "McodeProtocolRequestTimeoutError") return "model-timeout";
  return ISSUE_BY_MODEL_ERROR.get(data?.code) ?? "model-failed";
}
