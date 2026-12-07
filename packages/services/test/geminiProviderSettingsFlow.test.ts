import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ModelConfigObject, ProviderSettingsView } from "@mcode/provider";
import { createProviderRuntime, type ProviderRuntime } from "../src/model-provider/providerRuntime.js";
import { toGatewayModelOverride } from "../src/model-provider/providerFacadeServices.js";

/**
 * 设置页“创建 Gemini 协议供应商 → 添加模型 → 保存”的整条服务链路。
 * 规格：docs/builtin-provider-maintenance/mcode-model-rules.md
 *
 * 用户在 v4.0.7 报告的两个问题都出在这条链路上：添加模型保存时报 Schema 错误，以及 Gemini 协议下
 * 模型保存后不可用。这里用真实运行时（随包内置配置、真实的个人配置文件、真实的设置服务）复现
 * 界面发出的调用，不替换任何解析或保存逻辑；只关闭远端内置配置同步，不发网络请求。
 */
const BUNDLED_BUILTIN_FILE = resolve(
  import.meta.dirname,
  "../../../config/provider/mcode-builtin.json",
);
const GEMINI_BASE_URL = "https://relay.example.test/api/llm_proxy/gemini/v1beta";

let root: string;
let runtime: ProviderRuntime;
let providerId: string;

function findModel(view: ProviderSettingsView, modelId: string) {
  const provider = view.providers.find((item) => item.providerId === providerId);
  return provider?.models.find((model) => model.modelId === modelId);
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "mcode-gemini-settings-"));
  runtime = createProviderRuntime({
    zcodeBuiltinFilePath: BUNDLED_BUILTIN_FILE,
    zcodeBuiltinActiveFilePath: join(root, "active", "mcode-builtin.json"),
    personalFilePath: join(root, "provider_config.json"),
    personalPollingIntervalMs: false,
    watch: false,
  });
  const created = await runtime.providerSettings.createPersonalProvider({
    providerName: "Gemini relay",
    initialConfig: {
      api: { type: "google-generative-ai", baseUrl: GEMINI_BASE_URL },
      access: { type: "api-key", apiKey: "test-key" },
    },
  });
  providerId = created.providerId;
});

afterEach(async () => {
  runtime.dispose();
  await rm(root, { recursive: true, force: true });
});

describe("Gemini 协议供应商的设置链路", () => {
  it("智能配置添加 Gemini 型号后可执行，参数来自规则层", async () => {
    // 添加模型对话框在智能配置下发送的是空的个人覆盖。
    const view = await runtime.providerSettings.addPersonalModel(
      providerId,
      "gemini-4-neon",
      {},
      true,
    );
    const model = findModel(view, "gemini-4-neon");
    expect(model?.issues).toEqual([]);
    expect(model?.executable).toBe(true);
    const config = model?.effectiveConfig as ModelConfigObject;
    expect(config.properties?.contextWindow).toBe(1_048_576);
    expect(config.properties?.inputFormat?.supportsImage).toBe(true);
    expect(config.optionSpecs?.maxOutputTokens).toEqual({
      max: 65_536,
      map: '{"generationConfig": {"maxOutputTokens": maxOutputTokens}}',
    });
    expect(config.optionSpecs?.reasoningLevel?.values).toEqual(["low", "medium", "high", "xhigh"]);
  });

  it("规则库不认识的型号也能保存并执行，且不被标成已匹配", async () => {
    const resolution = await runtime.providerSettings.resolveModelConfig({
      providerId,
      modelId: "relay-private-model",
    });
    expect(resolution.issues).toEqual([]);
    expect(resolution.hasSpecificRule).toBe(false);

    const view = await runtime.providerSettings.addPersonalModel(
      providerId,
      "relay-private-model",
      {},
      true,
    );
    expect(findModel(view, "relay-private-model")?.executable).toBe(true);
  });

  it("发现模型产生的稀疏覆盖能保存，并覆盖规则层的默认值", async () => {
    // 发现弹窗保存的内容：网关返回的型号事实，加上图片实测的结论。
    const gateway = toGatewayModelOverride({
      modelId: "relay-private-model",
      contextWindow: 200_000,
      maxOutputTokens: 8_192,
    });
    const personal: ModelConfigObject = {
      ...gateway,
      properties: { ...gateway.properties, inputFormat: { supportsImage: true } },
    };
    const view = await runtime.providerSettings.addPersonalModel(
      providerId,
      "relay-private-model",
      personal,
      true,
    );
    const model = findModel(view, "relay-private-model");
    expect(model?.issues).toEqual([]);
    expect(model?.executable).toBe(true);
    const config = model?.effectiveConfig as ModelConfigObject;
    expect(config.properties?.contextWindow).toBe(200_000);
    expect(config.properties?.inputFormat?.supportsImage).toBe(true);
    expect(config.optionSpecs?.maxOutputTokens?.max).toBe(8_192);
    // 参数映射不来自个人覆盖，必须由规则层补齐。
    expect(config.optionSpecs?.maxOutputTokens?.map).toContain("generationConfig");
  });

  it("保存结果写入个人配置文件，重新加载后仍可执行", async () => {
    await runtime.providerSettings.addPersonalModel(providerId, "gemini-3.8-flash", {}, true);
    const saved = JSON.parse(await readFile(join(root, "provider_config.json"), "utf8")) as {
      config: { modelConfigRules: { providerModelRules: unknown[]; manualProviderModelRules: unknown[] } };
    };
    // 智能配置只保存稀疏覆盖，不生成手动完整配置。
    expect(saved.config.modelConfigRules.manualProviderModelRules).toEqual([]);

    runtime.dispose();
    runtime = createProviderRuntime({
      zcodeBuiltinFilePath: BUNDLED_BUILTIN_FILE,
      zcodeBuiltinActiveFilePath: join(root, "active", "mcode-builtin.json"),
      personalFilePath: join(root, "provider_config.json"),
      personalPollingIntervalMs: false,
      watch: false,
    });
    const model = findModel(await runtime.providerSettings.getView(), "gemini-3.8-flash");
    expect(model?.executable).toBe(true);
    expect(
      (model?.effectiveConfig as ModelConfigObject).optionSpecs?.reasoningLevel?.values,
    ).toEqual(["low", "medium", "high"]);
  });
});
