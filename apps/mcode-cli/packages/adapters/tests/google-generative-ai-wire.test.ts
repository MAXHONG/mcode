import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { generateText, streamText } from "ai";
import { describe, expect, it } from "vitest";
import {
  ModelConfigRules,
  composeMcodeModelRules,
  parseMcodeBuiltinModelConfigRules,
} from "@mcode/provider";
import { AiSdkModelExecution, isProviderBusinessError } from "../src/model/model-execution.js";
import { detectProviderBusinessFinishError } from "../src/model/provider-finish-business-error.js";

type ProviderFetch = typeof globalThis.fetch;

/**
 * Google Gemini 协议（google-generative-ai）的请求体验收。
 * 规格：docs/builtin-provider-maintenance/mcode-model-rules.md
 *
 * v4.0.7 接入该协议时只做了类型检查，没有发过一次请求：规则层没有它的参数映射，模型根本进不了
 * 可执行名单。这里走真实的 bindModel → resolveRequest → AI SDK 链路，参数映射取自随包的真实
 * 内置规则与 Mcode 规则的合成结果，不手写映射字符串。
 */
const API_TYPE = "google-generative-ai";
const PROVIDER_ID = "gemini-relay";
// 用户实际使用的地址形状：自定义路径下的 v1beta。
const BASE_URL = "https://relay.example.test/api/llm_proxy/gemini/v1beta";
const API_KEY = "test-gemini-key";

const bundled = JSON.parse(
  readFileSync(
    resolve(import.meta.dirname, "../../../../../config/provider/mcode-builtin.json"),
    "utf8",
  ),
) as { config: { modelConfigRules: unknown } };
const rules = ModelConfigRules.composeEffective(
  composeMcodeModelRules(parseMcodeBuiltinModelConfigRules(bundled.config.modelConfigRules)),
  ModelConfigRules.empty(),
);

function resolveOptionSpecs(modelId: string) {
  const config = rules.resolve({
    providerId: PROVIDER_ID,
    templateId: null,
    modelId,
    apiType: API_TYPE,
    baseUrl: BASE_URL,
  });
  expect(config.validateComplete(["model"])).toEqual([]);
  const specs = config.toJSON().optionSpecs!;
  return {
    reasoningLevel: {
      values: specs.reasoningLevel!.values!,
      map: specs.reasoningLevel!.map!,
    },
    maxOutputTokens: { max: specs.maxOutputTokens!.max!, map: specs.maxOutputTokens!.map! },
  };
}

interface CapturedRequest {
  readonly url: string;
  readonly headers: Headers;
  readonly body: Record<string, unknown>;
}

function bind(modelId: string, transport: ProviderFetch, baseUrl = BASE_URL) {
  const optionSpecs = resolveOptionSpecs(modelId);
  const execution = new AiSdkModelExecution({}, { transport });
  const bound = execution.bindModel({
    providerId: PROVIDER_ID,
    modelId,
    supportsJsonSchemaOutput: false,
    optionSpecs,
    providerConfig: {
      api: { type: API_TYPE, baseUrl },
      access: { type: "api-key", apiKey: API_KEY },
    } as never,
  });
  return { bound, optionSpecs };
}

function capturingTransport(
  respond: () => Response,
): { transport: ProviderFetch; requests: CapturedRequest[] } {
  const requests: CapturedRequest[] = [];
  const transport: ProviderFetch = async (input, init) => {
    const request = new Request(input as RequestInfo, init);
    requests.push({
      url: request.url,
      headers: request.headers,
      body: (await request.json()) as Record<string, unknown>,
    });
    return respond();
  };
  return { transport, requests };
}

const GENERATE_RESPONSE = {
  candidates: [
    { content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP", index: 0 },
  ],
  usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1, totalTokenCount: 4 },
};

function sseResponse(frames: readonly unknown[]): Response {
  return new Response(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

describe("Google Gemini 协议请求体", () => {
  it("非流式：URL、鉴权头与 generationConfig 字段", async () => {
    const { transport, requests } = capturingTransport(() => Response.json(GENERATE_RESPONSE));
    const { bound, optionSpecs } = bind("gemini-4-neon", transport);
    expect(optionSpecs.reasoningLevel.values).toEqual(["low", "medium", "high", "xhigh"]);

    const resolved = bound.resolveRequest({
      options: { reasoningLevel: "xhigh", maxOutputTokens: 4_096 },
    });
    expect(resolved.providerKind).toBe("google");
    const result = await generateText({ model: resolved.model, prompt: "hello" });

    expect(result.text).toBe("ok");
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe(`${BASE_URL}/models/gemini-4-neon:generateContent`);
    expect(requests[0]!.headers.get("x-goog-api-key")).toBe(API_KEY);
    expect(requests[0]!.headers.get("authorization")).toBeNull();
    expect(requests[0]!.body.generationConfig).toMatchObject({
      maxOutputTokens: 4_096,
      thinkingConfig: { thinkingLevel: "xhigh", includeThoughts: true },
    });
    // 其余协议的参数名不得出现在 Gemini 请求体里。
    for (const foreign of ["max_tokens", "max_completion_tokens", "max_output_tokens", "thinking"]) {
      expect(requests[0]!.body).not.toHaveProperty(foreign);
    }
    expect(requests[0]!.body.contents).toEqual([{ role: "user", parts: [{ text: "hello" }] }]);
  });

  it("流式：使用 streamGenerateContent，携带 includeThoughts 并解析 thought 分片为 reasoning", async () => {
    const { transport, requests } = capturingTransport(() =>
      sseResponse([
        {
          candidates: [
            { content: { role: "model", parts: [{ thought: true, text: "先分析问题" }] }, index: 0 },
          ],
        },
        { candidates: [{ content: { role: "model", parts: [{ text: "o" }] }, index: 0 }] },
        {
          candidates: [
            { content: { role: "model", parts: [{ text: "k" }] }, finishReason: "STOP", index: 0 },
          ],
          usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 },
        },
      ]),
    );
    const { bound } = bind("gemini-3.8-flash", transport);
    const resolved = bound.resolveRequest({
      options: { reasoningLevel: "low", maxOutputTokens: 1_024 },
    });

    const stream = streamText({ model: resolved.model, prompt: "hello" });
    const reasoningDeltas: string[] = [];
    for await (const part of stream.fullStream) {
      if (part.type === "reasoning-delta") reasoningDeltas.push(part.text);
    }
    expect(reasoningDeltas.join("")).toBe("先分析问题");
    expect(await stream.text).toBe("ok");

    expect(requests[0]!.url).toBe(
      `${BASE_URL}/models/gemini-3.8-flash:streamGenerateContent?alt=sse`,
    );
    expect(requests[0]!.body.generationConfig).toMatchObject({
      maxOutputTokens: 1_024,
      thinkingConfig: { thinkingLevel: "low", includeThoughts: true },
    });
    expect(resolved.streamTiming?.firstContentAt).toEqual(expect.any(Number));
  });

  it("Gemini 2.5 开启思考时仅发送 includeThoughts，老型号与非 Gemini 型号不发送思考参数", async () => {
    const { transport: t25, requests: r25 } = capturingTransport(() =>
      Response.json(GENERATE_RESPONSE),
    );
    const { bound: b25, optionSpecs: s25 } = bind("gemini-2.5-flash-lite", t25);
    expect(s25.reasoningLevel.values).toEqual(["disabled", "enabled"]);
    await generateText({
      model: b25.resolveRequest({ options: { reasoningLevel: "enabled", maxOutputTokens: 512 } })
        .model,
      prompt: "hello",
    });
    expect(r25[0]!.body.generationConfig).toEqual({
      maxOutputTokens: 512,
      thinkingConfig: { includeThoughts: true },
    });

    for (const modelId of ["gemini-2.0-flash", "some-proxy-model"]) {
      const { transport, requests } = capturingTransport(() => Response.json(GENERATE_RESPONSE));
      const { bound, optionSpecs } = bind(modelId, transport);
      expect(optionSpecs.reasoningLevel.values).toEqual(["disabled", "enabled"]);
      const resolved = bound.resolveRequest({
        options: { reasoningLevel: "enabled", maxOutputTokens: 512 },
      });
      await generateText({ model: resolved.model, prompt: "hello" });
      const generationConfig = requests[0]!.body.generationConfig as Record<string, unknown>;
      expect(generationConfig.maxOutputTokens).toBe(512);
      expect(generationConfig).not.toHaveProperty("thinkingConfig");
    }
  });

  it("Anthropic 协议下 Claude Opus 5.5 显式携带 thinking.display=summarized", async () => {
    const anthropicApiType = "anthropic-messages";
    const anthropicBaseUrl = "https://relay.example.test/anthropic";
    const config = rules.resolve({
      providerId: "anthropic-relay",
      templateId: null,
      modelId: "claude-opus-5-5",
      apiType: anthropicApiType,
      baseUrl: anthropicBaseUrl,
    });
    expect(config.validateComplete(["model"])).toEqual([]);
    const specs = config.toJSON().optionSpecs!;
    const { transport, requests } = capturingTransport(() =>
      Response.json({
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: [
          { type: "thinking", thinking: "思考过程", signature: "sig_1" },
          { type: "text", text: "ok" },
        ],
        stop_reason: "end_turn",
        usage: { input_tokens: 3, output_tokens: 5 },
      }),
    );
    const execution = new AiSdkModelExecution({}, { transport });
    const bound = execution.bindModel({
      providerId: "anthropic-relay",
      modelId: "claude-opus-5-5",
      supportsJsonSchemaOutput: true,
      optionSpecs: {
        reasoningLevel: {
          values: specs.reasoningLevel!.values!,
          map: specs.reasoningLevel!.map!,
        },
        maxOutputTokens: { max: specs.maxOutputTokens!.max!, map: specs.maxOutputTokens!.map! },
      },
      providerConfig: {
        api: { type: anthropicApiType, baseUrl: anthropicBaseUrl },
        access: { type: "api-key", apiKey: "test-anthropic-key" },
      } as never,
    });
    const resolved = bound.resolveRequest({
      options: { reasoningLevel: "high", maxOutputTokens: 8_192 },
    });
    const result = await generateText({ model: resolved.model, prompt: "hello" });
    expect(result.text).toBe("ok");
    expect(result.reasoningText).toBe("思考过程");
    expect(requests[0]!.body.thinking).toEqual({ type: "adaptive", display: "summarized" });
    expect(requests[0]!.body.output_config).toEqual({ effort: "high" });
  });

  it("Base URL 未带版本段时补 v1beta", async () => {
    const { transport, requests } = capturingTransport(() => Response.json(GENERATE_RESPONSE));
    const { bound } = bind("gemini-4-neon", transport, "https://generativelanguage.googleapis.com");
    const resolved = bound.resolveRequest({
      options: { reasoningLevel: "low", maxOutputTokens: 64 },
    });
    await generateText({ model: resolved.model, prompt: "hello" });
    expect(requests[0]!.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-4-neon:generateContent",
    );
  });
});

describe("Google Gemini 协议错误体", () => {
  async function failWith(body: unknown, status: number): Promise<unknown> {
    const { transport } = capturingTransport(
      () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
    );
    const { bound } = bind("gemini-4-neon", transport);
    const resolved = bound.resolveRequest({
      options: { reasoningLevel: "low", maxOutputTokens: 64 },
    });
    return generateText({ model: resolved.model, prompt: "hello", maxRetries: 0 }).then(
      () => undefined,
      (error: unknown) => error,
    );
  }

  it("Google 原生错误体保留上游原因与协议类型", async () => {
    const error = await failWith(
      { error: { code: 400, message: "Invalid thinking level.", status: "INVALID_ARGUMENT" } },
      400,
    );
    expect(isProviderBusinessError(error)).toBe(true);
    if (!isProviderBusinessError(error)) return;
    expect(error.providerKind).toBe("google");
    expect(error.providerMessage).toBe("Invalid thinking level.");
    expect(error.responseStatus).toBe(400);
  });

  it("中转把错误包在 detail 里时仍能读出上游原因", async () => {
    // 形状取自 2026-12-07 对用户端点的未鉴权请求返回。
    const error = await failWith(
      {
        detail: {
          error: {
            code: 401,
            message: "API key not valid. Please pass a valid API key.",
            status: "UNAUTHENTICATED",
          },
        },
      },
      401,
    );
    expect(isProviderBusinessError(error)).toBe(true);
    if (!isProviderBusinessError(error)) return;
    expect(error.providerKind).toBe("google");
    expect(error.providerMessage).toBe("API key not valid. Please pass a valid API key.");
    expect(error.responseStatus).toBe(401);
  });

  it("流式结束事件里的业务错误保留 Gemini 协议类型", () => {
    // 这条路径与上面的 HTTP 错误响应不同：错误来自流的 finish / error 事件，
    // 由 detectProviderBusinessFinishError 重建，此前会把 google 改写成 openai-compatible。
    const error = detectProviderBusinessFinishError({
      providerId: PROVIDER_ID,
      providerKind: "google",
      source: {
        type: "error",
        error: { code: 429, message: "Resource has been exhausted.", status: "RESOURCE_EXHAUSTED" },
      },
    });
    expect(error?.providerKind).toBe("google");
    expect(error?.providerCode).toBe("429");
    expect(error?.providerMessage).toBe("Resource has been exhausted.");
  });
});
