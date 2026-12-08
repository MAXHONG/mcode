import type { Event } from "@mcode/rpc";
import { ServiceChannels } from "@mcode/shared";
import {
  type ModelConfigObject,
  type ModelId,
  type ModelSelection,
  type ModelSelectionFacade,
  type ModelSelectionView,
  type ModelSelectionViewInput,
  type ProviderApiType,
  type ProviderConfigObject,
  type ProviderId,
  type ProviderSettingsFacade,
  type ProviderSettingsCreationResult,
  type ModelConfigResolution,
  type ProviderSettingsView,
  type ResolveModelConfigInput,
  type SavePersonalModelDraftInput,
} from "@mcode/provider";
import { createServiceDescriptor } from "../descriptors.js";
import type { ModelConnectivityResult } from "@mcode/shared";
import { createServiceLogger } from "../logger/serviceLogger.js";

export interface DiscoverProviderModelsInput {
  readonly providerId: ProviderId;
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly apiType?: ProviderApiType;
  readonly headers?: Record<string, string>;
}

export interface DiscoveredProviderModel {
  readonly modelId: string;
  readonly displayName?: string;
  readonly ownedBy?: string;
  /** 推荐规则里有针对该型号的规则；只命中匹配所有型号的基线时为 false。 */
  readonly matchedBuiltinRule: boolean;
  /** 网关 /models 明确返回的型号事实，是可直接按智能配置保存的稀疏覆盖；没有时为空对象。 */
  readonly gatewayOverride: ModelConfigObject;
  readonly resolution: ModelConfigResolution;
}

export interface DiscoverProviderModelsResult {
  readonly models: readonly DiscoveredProviderModel[];
  readonly endpointUrl: string;
}

export interface ProbeProviderModelCapabilitiesInput {
  readonly providerId: ProviderId;
  readonly modelId: ModelId;
  readonly baseUrl?: string;
  readonly apiKey?: string;
  readonly apiType?: ProviderApiType;
  readonly headers?: Record<string, string>;
}

export interface ProbeProviderModelCapabilitiesResult {
  readonly modelId: string;
  readonly reachable: boolean;
  /** null 表示这次实测无法判断，调用方不得据此改写配置。 */
  readonly supportsImage: boolean | null;
}

const DISCOVER_TIMEOUT_MS = 15_000;
const PROBE_TIMEOUT_MS = 12_000;
const ANTHROPIC_API_VERSION = "2023-06-01";
// 1x1 透明 PNG，仅 67 字节，用于极低开销实测模型是否接受图像输入。
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const KNOWN_ENDPOINT_SUFFIXES = [
  "/chat/completions",
  "/completions",
  "/responses",
  "/messages",
  "/models",
];

export function buildDiscoverModelsUrls(
  rawBaseUrl: string,
  apiType?: ProviderApiType,
): string[] {
  const trimmed = rawBaseUrl.trim().replace(/\/+$/u, "");
  if (!trimmed) throw new Error("Base URL is required to discover models");
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid Base URL: ${trimmed}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported Base URL protocol: ${parsed.protocol}`);
  }
  let pathname = parsed.pathname.replace(/\/+$/u, "");
  for (const suffix of KNOWN_ENDPOINT_SUFFIXES) {
    if (pathname.toLowerCase().endsWith(suffix)) {
      pathname = pathname.slice(0, -suffix.length);
      break;
    }
  }
  const base = `${parsed.origin}${pathname}`;
  const hasVersionSegment = /\/v\d+(?:alpha|beta)?$/iu.test(pathname);
  if (hasVersionSegment) {
    if (apiType === "anthropic-messages") {
      // 部分 Anthropic 兼容代理将 /models 挂在无 /v1 前缀路径下，404 时自动回退尝试一次。
      const withoutVersion = pathname.replace(/\/v\d+(?:alpha|beta)?$/iu, "");
      return [...new Set([`${base}/models`, `${parsed.origin}${withoutVersion}/models`])];
    }
    return [`${base}/models`];
  }
  if (apiType === "google-generative-ai") {
    return [...new Set([`${base}/v1beta/models`, `${base}/models`])];
  }
  return [...new Set([`${base}/v1/models`, `${base}/models`])];
}

function hasHeaderIgnoreCase(headers: Record<string, string>, target: string): boolean {
  const lower = target.toLowerCase();
  return Object.keys(headers).some((key) => key.toLowerCase() === lower);
}

interface RawDiscoveredModelRecord {
  readonly modelId: string;
  readonly displayName?: string;
  readonly ownedBy?: string;
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
  readonly supportsImage?: boolean;
}

function readPositiveNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : undefined;
}

export function parseDiscoveredModelsPayload(payload: unknown): RawDiscoveredModelRecord[] {
  const list = Array.isArray(payload)
    ? payload
    : payload && typeof payload === "object" && Array.isArray((payload as { data?: unknown }).data)
      ? (payload as { data: unknown[] }).data
      : payload &&
          typeof payload === "object" &&
          Array.isArray((payload as { models?: unknown }).models)
        ? (payload as { models: unknown[] }).models
        : [];
  const seen = new Set<string>();
  const results: RawDiscoveredModelRecord[] = [];
  for (const item of list) {
    if (typeof item === "string") {
      const id = item.trim();
      if (id && !seen.has(id)) {
        seen.add(id);
        results.push({ modelId: id });
      }
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const rawId =
      typeof record["id"] === "string"
        ? record["id"]
        : typeof record["name"] === "string"
          ? record["name"].replace(/^models\//u, "")
          : "";
    const modelId = rawId.trim();
    if (!modelId || seen.has(modelId)) continue;
    seen.add(modelId);
    const displayName =
      typeof record["display_name"] === "string"
        ? record["display_name"].trim()
        : typeof record["displayName"] === "string"
          ? record["displayName"].trim()
          : undefined;
    const ownedBy =
      typeof record["owned_by"] === "string" ? record["owned_by"].trim() : undefined;
    const arch =
      record["architecture"] && typeof record["architecture"] === "object"
        ? (record["architecture"] as Record<string, unknown>)
        : undefined;
    const caps =
      record["capabilities"] && typeof record["capabilities"] === "object"
        ? (record["capabilities"] as Record<string, unknown>)
        : undefined;
    const topProvider =
      record["top_provider"] && typeof record["top_provider"] === "object"
        ? (record["top_provider"] as Record<string, unknown>)
        : undefined;
    const contextWindow =
      readPositiveNumber(record["context_length"]) ??
      readPositiveNumber(record["context_window"]) ??
      readPositiveNumber(record["inputTokenLimit"]) ??
      readPositiveNumber(topProvider?.["context_length"]);
    const maxOutputTokens =
      readPositiveNumber(record["max_output_tokens"]) ??
      readPositiveNumber(record["max_completion_tokens"]) ??
      readPositiveNumber(record["outputTokenLimit"]) ??
      readPositiveNumber(topProvider?.["max_completion_tokens"]);
    const modalities = Array.isArray(arch?.["input_modalities"])
      ? (arch["input_modalities"] as unknown[]).map((v) => String(v).toLowerCase())
      : [];
    const supportsImage =
      typeof caps?.["vision"] === "boolean"
        ? caps["vision"]
        : modalities.length > 0
          ? modalities.includes("image")
          : undefined;
    results.push({
      modelId,
      ...(displayName ? { displayName } : {}),
      ...(ownedBy ? { ownedBy } : {}),
      ...(contextWindow ? { contextWindow } : {}),
      ...(maxOutputTokens ? { maxOutputTokens } : {}),
      ...(supportsImage !== undefined ? { supportsImage } : {}),
    });
  }
  return results.sort((left, right) => left.modelId.localeCompare(right.modelId));
}

/**
 * 把网关明确返回的型号事实转成稀疏覆盖，可直接按智能配置保存。
 *
 * 修复原因：这里曾按型号名猜测一整份配置并当作手动配置保存，字段形状与
 * manualModelConfigSchema 不符（缺能力开关与参数映射、多出 supportsText / supportsAudio），
 * 保存即报 Schema 错误。型号规则只在 @mcode/provider 的规则层维护；这里只转述网关给出的值，
 * 其余字段由规则层补齐。规格：docs/builtin-provider-maintenance/mcode-model-rules.md
 */
export function toGatewayModelOverride(raw: RawDiscoveredModelRecord): ModelConfigObject {
  const properties = {
    ...(raw.contextWindow ? { contextWindow: raw.contextWindow } : {}),
    ...(raw.supportsImage === undefined
      ? {}
      : { inputFormat: { supportsImage: raw.supportsImage } }),
  };
  return {
    ...(Object.keys(properties).length > 0 ? { properties } : {}),
    ...(raw.maxOutputTokens ? { optionSpecs: { maxOutputTokens: { max: raw.maxOutputTokens } } } : {}),
  };
}

/** 只有这些状态码的错误体才可能是在拒绝图片；鉴权、限流和服务端错误不说明型号能力。 */
const IMAGE_REJECTION_STATUS_CODES = new Set([400, 415, 422]);

/**
 * 图片输入实测：发送一张 1x1 PNG，看端点是否接受。
 *
 * 结论的边界：成功只说明端点接受了带图片的请求，不证明模型看懂了图片（个别网关会静默丢弃图片）；
 * 只有请求被明确以图片为由拒绝时才判定不支持，其余情况返回 null，调用方不得据此改写配置。
 * 不推断思考档位：一次回复里有没有思考内容，不能说明型号支持哪些档位。
 */
export async function probeProviderModelCapabilitiesImpl(options: {
  readonly baseUrl: string;
  readonly modelId: string;
  readonly apiKey?: string;
  readonly apiType?: ProviderApiType;
  readonly headers?: Record<string, string>;
  readonly fetchImpl?: typeof fetch;
}): Promise<ProbeProviderModelCapabilitiesResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const modelsUrl = buildDiscoverModelsUrls(options.baseUrl, options.apiType)[0]!;
  const isAnthropic = options.apiType === "anthropic-messages";
  const isGoogle = options.apiType === "google-generative-ai";
  const endpointUrl = isGoogle
    ? `${modelsUrl}/${encodeURIComponent(options.modelId)}:generateContent`
    : modelsUrl.replace(/\/models$/u, isAnthropic ? "/messages" : "/chat/completions");
  const trimmedKey = options.apiKey?.trim();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    ...(options.headers ?? {}),
  };
  if (trimmedKey) {
    if (isGoogle) {
      if (!hasHeaderIgnoreCase(headers, "x-goog-api-key")) headers["x-goog-api-key"] = trimmedKey;
    } else if (isAnthropic) {
      if (!hasHeaderIgnoreCase(headers, "x-api-key")) headers["x-api-key"] = trimmedKey;
      if (!hasHeaderIgnoreCase(headers, "anthropic-version")) {
        headers["anthropic-version"] = ANTHROPIC_API_VERSION;
      }
    } else if (!hasHeaderIgnoreCase(headers, "authorization")) {
      headers["Authorization"] = `Bearer ${trimmedKey}`;
    }
  }

  const body = isGoogle
    ? {
        contents: [{ role: "user", parts: [{ text: "ok" }, { inlineData: { mimeType: "image/png", data: TINY_PNG_BASE64 } }] }],
        generationConfig: { maxOutputTokens: 16 },
      }
    : isAnthropic
      ? {
          model: options.modelId,
          max_tokens: 16,
          messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: TINY_PNG_BASE64 } }, { type: "text", text: "ok" }] }],
        }
      : {
          model: options.modelId,
          max_tokens: 16,
          messages: [{ role: "user", content: [{ type: "text", text: "ok" }, { type: "image_url", image_url: { url: `data:image/png;base64,${TINY_PNG_BASE64}` } }] }],
        };

  try {
    const response = await fetchImpl(endpointUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return { modelId: options.modelId, reachable: true, supportsImage: true };
    }
    const errText = (await response.text().catch(() => "")).toLowerCase();
    const clearlyNoVision =
      IMAGE_REJECTION_STATUS_CODES.has(response.status) &&
      (/(?:image|vision|multimodal|media_type|image_url|inline_?data).*(?:not support|unsupported|invalid|not allow|cannot|disable)/iu.test(
        errText,
      ) ||
        /does not support image/iu.test(errText));
    return {
      modelId: options.modelId,
      reachable: response.status < 500,
      supportsImage: clearlyNoVision ? false : null,
    };
  } catch {
    return { modelId: options.modelId, reachable: false, supportsImage: null };
  }
}

export async function fetchAndMatchProviderModels(options: {
  readonly providerId: ProviderId;
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly apiType?: ProviderApiType;
  readonly headers?: Record<string, string>;
  readonly resolveModelConfig: (modelId: string) => Promise<ModelConfigResolution>;
  readonly fetchImpl?: typeof fetch;
}): Promise<DiscoverProviderModelsResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const candidateUrls = buildDiscoverModelsUrls(options.baseUrl, options.apiType);
  const trimmedKey = options.apiKey?.trim();
  const buildAuthHeaders = (mode: "anthropic" | "google" | "bearer"): Record<string, string> => {
    const next: Record<string, string> = {
      Accept: "application/json",
      ...(options.headers ?? {}),
    };
    if (!trimmedKey) return next;
    if (mode === "google") {
      if (!hasHeaderIgnoreCase(next, "x-goog-api-key")) next["x-goog-api-key"] = trimmedKey;
    } else if (mode === "anthropic") {
      if (!hasHeaderIgnoreCase(next, "x-api-key")) next["x-api-key"] = trimmedKey;
      if (!hasHeaderIgnoreCase(next, "anthropic-version")) {
        next["anthropic-version"] = ANTHROPIC_API_VERSION;
      }
    } else if (!hasHeaderIgnoreCase(next, "authorization")) {
      next["Authorization"] = `Bearer ${trimmedKey}`;
    }
    return next;
  };
  const authVariants = trimmedKey
    ? options.apiType === "google-generative-ai"
      ? [buildAuthHeaders("google"), buildAuthHeaders("bearer")]
      : options.apiType === "anthropic-messages"
        ? [buildAuthHeaders("anthropic"), buildAuthHeaders("bearer")]
        : [buildAuthHeaders("bearer"), buildAuthHeaders("anthropic")]
    : [buildAuthHeaders("bearer")];

  let lastError: Error | undefined;
  let sawNon404Failure = false;
  for (const endpointUrl of candidateUrls) {
    for (let authIndex = 0; authIndex < authVariants.length; authIndex += 1) {
      try {
        const response = await fetchImpl(endpointUrl, {
          method: "GET",
          headers: authVariants[authIndex]!,
          signal: AbortSignal.timeout(DISCOVER_TIMEOUT_MS),
        });
        if (!response.ok) {
          const bodyText = (await response.text().catch(() => "")).slice(0, 200).trim();
          lastError = new Error(
            `HTTP ${response.status} ${response.statusText}${bodyText ? `: ${bodyText}` : ""}`,
          );
          if (response.status !== 404) {
            sawNon404Failure = true;
          }
          // 401/403 时自动切换 Bearer <-> x-api-key 重试，兼容 OneAPI / NewAPI 等各类中转站。
          if ((response.status === 401 || response.status === 403) && authIndex + 1 < authVariants.length) {
            continue;
          }
          if (response.status === 404) {
            if (endpointUrl !== candidateUrls.at(-1)) break;
            if (!sawNon404Failure) {
              throw new Error(
                `该供应商端点未提供 /models 模型列表接口（${lastError.message}），请点击「添加模型」手动输入模型 ID（支持智能配置自动匹配参数）。`,
              );
            }
            throw lastError;
          }
          throw lastError;
        }
        const payload: unknown = await response.json();
        const rawModels = parseDiscoveredModelsPayload(payload);
        const matchedModels = await Promise.all(
          rawModels.map(async (raw): Promise<DiscoveredProviderModel> => {
            const resolution = await options.resolveModelConfig(raw.modelId);
            return {
              modelId: raw.modelId,
              ...(raw.displayName ? { displayName: raw.displayName } : {}),
              ...(raw.ownedBy ? { ownedBy: raw.ownedBy } : {}),
              // 修复原因：这里曾用“解析完整且有上下文窗口”判断是否匹配。内置基线对任何型号都给出
              // 完整配置，该条件恒为真，所有型号都被标成已匹配，添加时的实测也因此从未执行。
              matchedBuiltinRule: resolution.hasSpecificRule,
              gatewayOverride: toGatewayModelOverride(raw),
              resolution,
            };
          }),
        );
        return { models: matchedModels, endpointUrl };
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        if (lastError.message.includes("未提供 /models")) {
          throw lastError;
        }
        if (endpointUrl === candidateUrls.at(-1) && authIndex + 1 >= authVariants.length) {
          throw lastError;
        }
      }
    }
  }
  throw lastError ?? new Error("Failed to discover models");
}

export type {
  ProviderSettingsProviderView,
  ModelSelectionView,
  ModelSelectionViewInput,
  ProviderSettingsView,
} from "@mcode/provider";

export interface IProviderSettingsService {
  readonly onDidChange: Event<ProviderSettingsView>;
  getView(): Promise<ProviderSettingsView>;
  refresh(reason: string): Promise<ProviderSettingsView>;
  createPersonalProvider(
    input?: Parameters<ProviderSettingsFacade["createPersonalProvider"]>[0],
  ): Promise<ProviderSettingsCreationResult>;
  resolveModelConfig(input: ResolveModelConfigInput): Promise<ModelConfigResolution>;
  savePersonalProviderOverlay(
    providerId: ProviderId,
    config: ProviderConfigObject,
    metadata?: Parameters<ProviderSettingsFacade["savePersonalProviderOverlay"]>[2],
  ): Promise<ProviderSettingsView>;
  deletePersonalProvider(providerId: ProviderId): Promise<ProviderSettingsView>;
  reorderPersonalProviders(providerIds: readonly ProviderId[]): Promise<ProviderSettingsView>;
  reorderPersonalModels(
    providerId: ProviderId,
    modelIds: readonly ModelId[],
  ): Promise<ProviderSettingsView>;
  addPersonalModel(
    providerId: ProviderId,
    modelId: ModelId,
    config: ModelConfigObject,
    useRecommendedConfig?: boolean,
  ): Promise<ProviderSettingsView>;
  renamePersonalModel(
    providerId: ProviderId,
    currentModelId: ModelId,
    nextModelId: ModelId,
  ): Promise<ProviderSettingsView>;
  deletePersonalModel(providerId: ProviderId, modelId: ModelId): Promise<ProviderSettingsView>;
  savePersonalModelDraft(input: SavePersonalModelDraftInput): Promise<ProviderSettingsView>;
  setPersonalModelEnabled(
    providerId: ProviderId,
    modelId: ModelId,
    enabled: boolean,
  ): Promise<ProviderSettingsView>;
  /** 测试已经保存并进入目标 Environment Registry 的正式 Model。 */
  testModelConnectivity(
    input: ProviderSettingsConnectivityRequest,
  ): Promise<ModelConnectivityResult>;
  /** 调用服务商 /models 端点自动发现可用模型，并按内置规则匹配参数框架。 */
  discoverProviderModels(
    input: DiscoverProviderModelsInput,
  ): Promise<DiscoverProviderModelsResult>;
  /** 极轻量实测模型是否支持视觉输入与思考/推理输出。 */
  probeProviderModelCapabilities(
    input: ProbeProviderModelCapabilitiesInput,
  ): Promise<ProbeProviderModelCapabilitiesResult>;
}

export const IProviderSettingsService = createServiceDescriptor<IProviderSettingsService>(
  ServiceChannels.ProviderSettings,
);

export interface ProviderSettingsConnectivityTestInput {
  readonly workspacePath: string;
  readonly workspaceIdentity?: string;
  readonly providerId: ProviderId;
  readonly modelId: ModelId;
}

export interface ProviderSettingsConnectivityRequest {
  readonly workspacePath: string;
  readonly workspaceIdentity?: string;
  readonly providerId: ProviderId;
  readonly modelId: ModelId;
}

export type ProviderSettingsConnectivityTester = (
  input: ProviderSettingsConnectivityTestInput,
) => Promise<ModelConnectivityResult>;

export interface IModelSelectionService {
  readonly onDidChange: Event<ModelSelectionView>;
  getView(input?: ModelSelectionViewInput): Promise<ModelSelectionView>;
}

export interface ModelSelectionConfiguredDefaultSource {
  read(): Promise<ModelSelection | undefined>;
  onDidChange?(listener: () => void): () => void;
}

export const IModelSelectionService = createServiceDescriptor<IModelSelectionService>(
  ServiceChannels.ModelSelection,
);

export function createProviderSettingsService(
  facade: ProviderSettingsFacade,
  ensureReady: () => Promise<void> = async () => {},
  testConnectivity?: ProviderSettingsConnectivityTester,
): IProviderSettingsService {
  return {
    onDidChange: toEvent((listener) => facade.onDidChange(listener)),
    getView: async () => {
      await ensureReady();
      return facade.getView();
    },
    refresh: async (reason) => {
      await ensureReady();
      return facade.refresh(reason);
    },
    createPersonalProvider: async (input) => {
      await ensureReady();
      return facade.createPersonalProvider(input);
    },
    resolveModelConfig: async (input) => {
      await ensureReady();
      // 型号识别只在规则层完成；这里不再替换解析结果，否则会丢掉规则层给出的参数映射。
      return facade.resolveModelConfig(input);
    },
    savePersonalProviderOverlay: async (providerId, config, metadata) => {
      await ensureReady();
      return facade.savePersonalProviderOverlay(providerId, config, metadata);
    },
    deletePersonalProvider: async (providerId) => {
      await ensureReady();
      return facade.deletePersonalProvider(providerId);
    },
    reorderPersonalProviders: async (providerIds) => {
      await ensureReady();
      return facade.reorderPersonalProviders(providerIds);
    },
    reorderPersonalModels: async (providerId, modelIds) => {
      await ensureReady();
      return facade.reorderPersonalModels(providerId, modelIds);
    },
    addPersonalModel: async (providerId, modelId, config, useRecommendedConfig) => {
      await ensureReady();
      return facade.addPersonalModel(providerId, modelId, config, useRecommendedConfig);
    },
    renamePersonalModel: async (providerId, currentModelId, nextModelId) => {
      await ensureReady();
      return facade.renamePersonalModel(providerId, currentModelId, nextModelId);
    },
    deletePersonalModel: async (providerId, modelId) => {
      await ensureReady();
      return facade.deletePersonalModel(providerId, modelId);
    },
    savePersonalModelDraft: async (input) => {
      await ensureReady();
      return facade.savePersonalModelDraft(input);
    },
    setPersonalModelEnabled: async (providerId, modelId, enabled) => {
      await ensureReady();
      return facade.setPersonalModelEnabled(providerId, modelId, enabled);
    },
    testModelConnectivity: async (input) => {
      await ensureReady();
      if (!testConnectivity) {
        throw new Error("当前 Environment 未装配模型连通性测试能力");
      }
      await facade.waitForProviderOperations(input.providerId);
      // 禁用对象仍存在于配置视图，但不进入执行 Registry；不能把未发布误报成配置丢失。
      // 只消费操作完成后的公共资格，不另查 Key、权益，也不替代目标 Environment 最终校验。
      const provider = facade
        .getView()
        .providers.find((item) => item.providerId === input.providerId);
      const model = provider?.models.find((item) => item.modelId === input.modelId);
      const unavailable =
        !provider || !provider.enabled
          ? "provider-unavailable"
          : !model || !model.enabled || model.issues.length > 0
            ? "model-unavailable"
            : !provider.executable
              ? "provider-unavailable"
              : !model.executable
                ? "model-unavailable"
                : undefined;
      if (unavailable) {
        return {
          success: false,
          error: {
            code: unavailable,
            message:
              unavailable === "provider-unavailable"
                ? "This provider is currently unavailable for connectivity testing."
                : "This model is currently unavailable for connectivity testing.",
          },
        };
      }
      return testConnectivity({
        workspacePath: input.workspacePath,
        ...(input.workspaceIdentity ? { workspaceIdentity: input.workspaceIdentity } : {}),
        providerId: input.providerId,
        modelId: input.modelId,
      });
    },
    discoverProviderModels: async (input) => {
      await ensureReady();
      const baseUrl = input.baseUrl?.trim() || "";
      return fetchAndMatchProviderModels({
        providerId: input.providerId,
        baseUrl,
        ...(input.apiKey ? { apiKey: input.apiKey } : {}),
        ...(input.apiType ? { apiType: input.apiType } : {}),
        ...(input.headers ? { headers: input.headers } : {}),
        resolveModelConfig: async (modelId) =>
          facade.resolveModelConfig({ providerId: input.providerId, modelId }),
      });
    },
    probeProviderModelCapabilities: async (input) => {
      await ensureReady();
      return probeProviderModelCapabilitiesImpl({
        baseUrl: input.baseUrl?.trim() || "",
        modelId: input.modelId,
        ...(input.apiKey ? { apiKey: input.apiKey } : {}),
        ...(input.apiType ? { apiType: input.apiType } : {}),
        ...(input.headers ? { headers: input.headers } : {}),
      });
    },
  };
}

export function createModelSelectionService(
  facade: ModelSelectionFacade,
  ensureReady: () => Promise<void> = async () => {},
  configuredDefaultSource?: ModelSelectionConfiguredDefaultSource,
): IModelSelectionService & { dispose(): void } {
  const log = createServiceLogger("model-selection");
  let revision = 0;
  let disposed = false;
  const listeners = new Set<(view: ModelSelectionView) => void>();
  const getView = async (input?: ModelSelectionViewInput): Promise<ModelSelectionView> => {
    await ensureReady();
    if (disposed) throw new Error("ModelSelectionService 已 dispose");
    const configuredDefault = await configuredDefaultSource?.read();
    if (disposed) throw new Error("ModelSelectionService 已 dispose");
    const base = facade.getView(configuredDefault);
    if (revision < base.revision) revision = base.revision;
    return facade.getView(configuredDefault, revision, input);
  };
  const emit = (): void => {
    if (disposed) return;
    revision += 1;
    void getView().then(
      (view) => {
        if (disposed) return;
        for (const listener of listeners) listener(view);
      },
      (error: unknown) => {
        // Registry 事件触发的异步 View 重建没有 owner；Host dispose 后它仍会继续
        // 读取已释放的配置仓库，并形成未处理 rejection。dispose 是明确的取消边界；仅在服务
        // 仍存活时记录真实读取失败。
        if (disposed) return;
        log.warn(undefined, `ModelSelection View 刷新失败: ${String(error)}`);
      },
    );
  };
  const disposeFacade = facade.onDidChange(emit);
  const disposeConfiguredDefault = configuredDefaultSource?.onDidChange?.(emit);

  return {
    onDidChange: (listener) => {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    getView,
    dispose() {
      if (disposed) return;
      disposed = true;
      disposeFacade();
      disposeConfiguredDefault?.();
      listeners.clear();
    },
  };
}

function toEvent<T>(subscribe: (listener: (event: T) => void) => () => void): Event<T> {
  return (listener) => {
    const dispose = subscribe(listener);
    return { dispose };
  };
}
