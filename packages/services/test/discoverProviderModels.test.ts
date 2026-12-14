import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ModelConfigRules,
  composeMcodeModelRules,
  parseMcodeBuiltinModelConfigRules,
  parseModelConfig,
  type ModelConfigResolution,
} from "@mcode/provider";
import {
  buildDiscoverModelsUrls,
  fetchAndMatchProviderModels,
  parseDiscoveredModelsPayload,
  probeProviderModelCapabilitiesImpl,
  toGatewayModelOverride,
} from "../src/model-provider/providerFacadeServices.js";

/**
 * 回归依据：docs/builtin-provider-maintenance/mcode-model-rules.md。
 * 这里的规则一律来自随包的真实内置配置和真实解析器，不手写配置对象充当解析结果：
 * 此前的测试只断言自造字段，没能发现保存时的 Schema 错误和 Gemini 协议缺参数映射。
 */
const API_TYPES = [
  "anthropic-messages",
  "openai-chat-completions",
  "openai-responses",
  "google-generative-ai",
] as const;
const PROVIDER_ID = "p1";
const BASE_URL = "https://relay.example.com/v1";

const bundled = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../../../config/provider/mcode-builtin.json"), "utf8"),
) as { config: { modelConfigRules: unknown } };
const upstreamRules = parseMcodeBuiltinModelConfigRules(bundled.config.modelConfigRules);
const builtinRules = composeMcodeModelRules(upstreamRules);

function ruleInput(modelId: string, apiType: string) {
  return { providerId: PROVIDER_ID, templateId: null, modelId, apiType, baseUrl: BASE_URL };
}

function resolveWith(personal: ModelConfigRules, modelId: string, apiType: string) {
  return ModelConfigRules.composeEffective(builtinRules, personal).resolve(
    ruleInput(modelId, apiType),
  );
}

/** 与 ProviderSettingsFacade.resolveModelConfig 的无草稿分支等价，但直接用真实规则。 */
function resolution(modelId: string, apiType: string): ModelConfigResolution {
  const config = resolveWith(ModelConfigRules.empty(), modelId, apiType);
  return {
    inheritedConfig: config.toJSON(),
    effectiveConfig: config.toJSON(),
    issues: config.validateComplete(["model"]),
    hasSpecificRule: builtinRules.matchesSpecificRule(ruleInput(modelId, apiType)),
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("Mcode 模型规则合成", () => {
  it.each(API_TYPES)("%s 协议下 Gemini 与未知型号都解析为完整配置", (apiType) => {
    for (const modelId of ["gemini-4-neon", "models/gemini-3.8-flash", "totally-unknown-model"]) {
      expect(resolution(modelId, apiType).issues).toEqual([]);
    }
  });

  it("Gemini 协议把输出上限与思考档位（含 includeThoughts）写进 generationConfig", () => {
    const specs = resolution("gemini-4-neon", "google-generative-ai").effectiveConfig.optionSpecs;
    expect(specs?.maxOutputTokens).toEqual({
      max: 65_536,
      map: '{"generationConfig": {"maxOutputTokens": maxOutputTokens}}',
    });
    expect(specs?.reasoningLevel?.values).toEqual(["low", "medium", "high", "xhigh"]);
    expect(specs?.reasoningLevel?.map).toContain("thinkingLevel");
    expect(specs?.reasoningLevel?.map).toContain('"includeThoughts": true');
    for (const id of ["models/gemini-4-carbon", "google/gemini-4-argon", "gemini-4-hydrogen"]) {
      const google = resolution(id, "google-generative-ai").effectiveConfig.optionSpecs;
      expect(google?.reasoningLevel?.map).toContain('"includeThoughts": true');
      expect(google?.reasoningLevel?.map).toContain("thinkingLevel");
      const interactions = resolution(id, "google-interactions").effectiveConfig.optionSpecs;
      expect(interactions?.reasoningLevel?.map ?? "").not.toContain("includeThoughts");
    }
    // Gemini 2.5 不发送 thinkingLevel，但开启思考时显式打开 includeThoughts 返回思考摘要。
    const gemini25Map = resolution("gemini-2.5-flash-lite", "google-generative-ai").effectiveConfig
      .optionSpecs?.reasoningLevel?.map;
    expect(gemini25Map).toContain('"includeThoughts": true');
    expect(gemini25Map).not.toContain("thinkingLevel");
    // 更老的 Gemini 2.0 保持基线不发思考参数。
    expect(
      resolution("gemini-2.0-flash", "google-generative-ai").effectiveConfig.optionSpecs
        ?.reasoningLevel?.map,
    ).toBe("{}");
  });

  it("Claude 4.6/5/5.5 在 anthropic-messages 下显式开启 thinking.display=summarized", () => {
    for (const modelId of [
      "claude-opus-5-5",
      "claude-opus-5",
      "claude-opus-4-7",
      "claude-sonnet-5-5",
      "anthropic/claude-opus-5.5",
    ]) {
      const map = resolution(modelId, "anthropic-messages").effectiveConfig.optionSpecs
        ?.reasoningLevel?.map;
      expect(map).toContain('"type": "adaptive"');
      expect(map).toContain('"display": "summarized"');
    }
  });

  it("上游已有具体规则的型号不受 Mcode 规则影响", () => {
    for (const [modelId, apiType] of [
      ["glm-5.3", "openai-chat-completions"],
      ["glm-5.3", "anthropic-messages"],
      ["gpt-5.4", "openai-responses"],
      ["totally-unknown-model", "openai-chat-completions"],
    ] as const) {
      expect(resolveWith(ModelConfigRules.empty(), modelId, apiType).toJSON()).toEqual(
        upstreamRules.resolve(ruleInput(modelId, apiType)).toJSON(),
      );
    }
  });

  it("只命中基线的型号不算已匹配", () => {
    expect(resolution("gemini-4-neon", "openai-chat-completions").hasSpecificRule).toBe(true);
    expect(resolution("hy-latest", "openai-chat-completions").hasSpecificRule).toBe(true);
    expect(resolution("totally-unknown-model", "openai-chat-completions").hasSpecificRule).toBe(
      false,
    );
    expect(resolution("totally-unknown-model", "google-generative-ai").hasSpecificRule).toBe(false);
  });
});

describe("发现模型", () => {
  it("从多种格式的 Base URL 推导候选 /models 地址", () => {
    expect(buildDiscoverModelsUrls("https://api.openai.com/v1")).toEqual([
      "https://api.openai.com/v1/models",
    ]);
    expect(buildDiscoverModelsUrls("https://api.openai.com/")).toEqual([
      "https://api.openai.com/v1/models",
      "https://api.openai.com/models",
    ]);
    expect(buildDiscoverModelsUrls("https://proxy.example.com/v1/chat/completions")).toEqual([
      "https://proxy.example.com/v1/models",
    ]);
    expect(
      buildDiscoverModelsUrls("https://generativelanguage.googleapis.com", "google-generative-ai"),
    ).toEqual([
      "https://generativelanguage.googleapis.com/v1beta/models",
      "https://generativelanguage.googleapis.com/models",
    ]);
    expect(
      buildDiscoverModelsUrls("https://relay.example.com/gemini/v1beta", "google-generative-ai"),
    ).toEqual(["https://relay.example.com/gemini/v1beta/models"]);
    expect(
      buildDiscoverModelsUrls("https://relay.example.com/api/anthropic/v1", "anthropic-messages"),
    ).toEqual([
      "https://relay.example.com/api/anthropic/v1/models",
      "https://relay.example.com/api/anthropic/models",
    ]);
  });

  it("Anthropic 协议所有候选 /models 均返回 404 时给出可操作的手动添加提示", async () => {
    const calledUrls: string[] = [];
    await expect(
      fetchAndMatchProviderModels({
        providerId: PROVIDER_ID,
        baseUrl: "https://relay.example.com/api/anthropic/v1",
        apiKey: "test-key",
        apiType: "anthropic-messages",
        resolveModelConfig: async (modelId) => resolution(modelId, "anthropic-messages"),
        fetchImpl: async (input) => {
          calledUrls.push(String(input));
          return jsonResponse({ detail: "Not Found" }, 404);
        },
      }),
    ).rejects.toThrow(/未提供 \/models 模型列表接口.*手动输入模型 ID/u);
    expect(calledUrls).toEqual([
      "https://relay.example.com/api/anthropic/v1/models",
      "https://relay.example.com/api/anthropic/models",
    ]);
  });

  it("解析 data / models / 字符串数组，并只保留网关明确给出的型号事实", () => {
    expect(
      parseDiscoveredModelsPayload({
        data: [
          { id: "gpt-4o", owned_by: "openai" },
          { id: "claude-sonnet-4", display_name: "Claude Sonnet 4" },
          { id: "gpt-4o" },
        ],
      }),
    ).toEqual([
      { modelId: "claude-sonnet-4", displayName: "Claude Sonnet 4" },
      { modelId: "gpt-4o", ownedBy: "openai" },
    ]);
    const [gemini] = parseDiscoveredModelsPayload({
      models: [
        { name: "models/gemini-4-neon", inputTokenLimit: 1_048_576, outputTokenLimit: 65_536 },
      ],
    });
    expect(gemini).toEqual({
      modelId: "gemini-4-neon",
      contextWindow: 1_048_576,
      maxOutputTokens: 65_536,
    });
    expect(toGatewayModelOverride(gemini!)).toEqual({
      properties: { contextWindow: 1_048_576 },
      optionSpecs: { maxOutputTokens: { max: 65_536 } },
    });
    expect(toGatewayModelOverride({ modelId: "plain" })).toEqual({});
  });

  it.each(API_TYPES)("%s：发现结果按智能配置保存后仍是完整配置", async (apiType) => {
    const result = await fetchAndMatchProviderModels({
      providerId: PROVIDER_ID,
      baseUrl: BASE_URL,
      apiKey: "test-key",
      apiType,
      resolveModelConfig: async (modelId) => resolution(modelId, apiType),
      fetchImpl: (async () =>
        jsonResponse({
          data: [
            { id: "gemini-4-neon" },
            {
              id: "my-private-model",
              context_length: 64_000,
              max_output_tokens: 4_096,
              capabilities: { vision: true },
            },
            { id: "bare-model" },
          ],
        })) as unknown as typeof fetch,
    });

    const byId = new Map(result.models.map((model) => [model.modelId, model]));
    expect(byId.get("gemini-4-neon")?.matchedBuiltinRule).toBe(true);
    expect(byId.get("my-private-model")?.matchedBuiltinRule).toBe(false);
    expect(byId.get("bare-model")?.gatewayOverride).toEqual({});

    for (const model of result.models) {
      // setExact 内部用智能保存的 Schema 校验；抛错即说明覆盖的字段形状不合法。
      const personal = ModelConfigRules.empty().setExact(
        PROVIDER_ID,
        model.modelId,
        parseModelConfig(model.gatewayOverride),
        true,
      );
      const saved = resolveWith(personal, model.modelId, apiType);
      expect(saved.validateComplete(["model"])).toEqual([]);
    }
    const privateModel = resolveWith(
      ModelConfigRules.empty().setExact(
        PROVIDER_ID,
        "my-private-model",
        parseModelConfig(byId.get("my-private-model")!.gatewayOverride),
        true,
      ),
      "my-private-model",
      apiType,
    ).toJSON();
    expect(privateModel.properties?.contextWindow).toBe(64_000);
    expect(privateModel.properties?.inputFormat?.supportsImage).toBe(true);
    expect(privateModel.optionSpecs?.maxOutputTokens?.max).toBe(4_096);
  });

  it("Anthropic 协议遇到 401 时改用 Bearer 重试", async () => {
    const seen: Array<Record<string, string>> = [];
    const result = await fetchAndMatchProviderModels({
      providerId: PROVIDER_ID,
      baseUrl: BASE_URL,
      apiKey: "sk-relay",
      apiType: "anthropic-messages",
      resolveModelConfig: async (modelId) => resolution(modelId, "anthropic-messages"),
      fetchImpl: (async (_url: string | URL, init?: RequestInit) => {
        seen.push(init?.headers as Record<string, string>);
        return seen.length === 1
          ? new Response("unauthorized", { status: 401 })
          : jsonResponse({ data: [{ id: "claude-sonnet-5" }] });
      }) as unknown as typeof fetch,
    });
    expect(seen[0]?.["x-api-key"]).toBe("sk-relay");
    expect(seen[1]?.["Authorization"]).toBe("Bearer sk-relay");
    expect(result.models.map((model) => model.modelId)).toEqual(["claude-sonnet-5"]);
  });

  it("Gemini 协议用 x-goog-api-key 请求 /models", async () => {
    await fetchAndMatchProviderModels({
      providerId: PROVIDER_ID,
      baseUrl: "https://relay.example.com/gemini/v1beta",
      apiKey: "g-key",
      apiType: "google-generative-ai",
      resolveModelConfig: async (modelId) => resolution(modelId, "google-generative-ai"),
      fetchImpl: (async (url: string | URL, init?: RequestInit) => {
        expect(String(url)).toBe("https://relay.example.com/gemini/v1beta/models");
        expect((init?.headers as Record<string, string>)["x-goog-api-key"]).toBe("g-key");
        return jsonResponse({ models: [{ name: "models/gemini-4-neon" }] });
      }) as unknown as typeof fetch,
    });
  });
});

describe("图片输入实测", () => {
  const probe = (
    apiType: (typeof API_TYPES)[number],
    respond: (url: string, init?: RequestInit) => Response,
  ) =>
    probeProviderModelCapabilitiesImpl({
      baseUrl: "https://relay.example.com/gemini/v1beta",
      modelId: "some-model",
      apiKey: "g-key",
      apiType,
      fetchImpl: (async (url: string | URL, init?: RequestInit) =>
        respond(String(url), init)) as unknown as typeof fetch,
    });

  it("请求被接受时判定接受图片，并按协议选择端点与鉴权头", async () => {
    const result = await probe("google-generative-ai", (url, init) => {
      expect(url).toBe("https://relay.example.com/gemini/v1beta/models/some-model:generateContent");
      expect((init?.headers as Record<string, string>)["x-goog-api-key"]).toBe("g-key");
      return jsonResponse({ candidates: [{ content: { parts: [{ text: "ok" }] } }] });
    });
    expect(result).toEqual({ modelId: "some-model", reachable: true, supportsImage: true });
  });

  it("只有以图片为由的 4xx 拒绝才判定不支持", async () => {
    expect(
      await probe(
        "openai-chat-completions",
        () => new Response("image_url is not supported by this model", { status: 400 }),
      ),
    ).toEqual({ modelId: "some-model", reachable: true, supportsImage: false });
  });

  it.each([
    [401, "API key not valid. Please pass a valid API key."],
    [429, "image generation quota is invalid for this account"],
    [503, "vision backend cannot serve requests"],
    [400, "model not found"],
  ])("HTTP %i（%s）无法判断，不改写配置", async (status, message) => {
    const result = await probe(
      "openai-chat-completions",
      () => new Response(message, { status }),
    );
    expect(result.supportsImage).toBeNull();
  });

  it("网络失败时无法判断", async () => {
    const result = await probe("anthropic-messages", () => {
      throw new Error("ECONNRESET");
    });
    expect(result).toEqual({ modelId: "some-model", reachable: false, supportsImage: null });
  });
});
