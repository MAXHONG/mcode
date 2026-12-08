import { z } from "zod";
import { modelConfigDataSchema } from "@mcode/shared/model-config";
import { providerConfigDataSchema, zhipuAccountAccessDataSchema } from "./provider-data-schema.js";
import { ModelConfig, ModelConfigRules, type ModelConfigRule } from "./model-config.js";
import { getMcodeModelRules, isCatchAllModelMatch } from "../mcode-model-rules/index.js";
import {
  ApiKeyAccessConfig,
  ProviderApiConfig,
  ProviderConfig,
  ProviderConfigMap,
  ProviderTemplate,
  ProviderTemplateMap,
  ZhipuAccountAccessConfig,
} from "./provider-config.js";
import {
  builtinModelConfigRulesSchema,
  personalModelConfigRulesSchema,
  builtinProviderConfigRulesSchema,
  personalProviderConfigRulesSchema,
  providerConfigRuleSchema,
  providerTemplateConfigRuleSchema,
  builtinProviderConfigRuleSchema,
  type ProviderConfigRuleData,
  type ProviderTemplateConfigRuleData,
} from "./rule-data-schema.js";

const accountProviderConfigSchema = providerConfigDataSchema
  .pick({ builtinModelIds: true })
  .extend({
    access: zhipuAccountAccessDataSchema.pick({ type: true, entitled: true }).nullable().optional(),
  });

export function parseProviderConfigMap(input: unknown): ProviderConfigMap {
  return createProviderRules(z.array(providerConfigRuleSchema).parse(input));
}

export function parseMcodeBuiltinProviderConfigMap(input: unknown): ProviderConfigMap {
  return createProviderRules(z.array(builtinProviderConfigRuleSchema).parse(input));
}

export function parseProviderTemplateMap(input: unknown): ProviderTemplateMap {
  return createTemplateRules(z.array(providerTemplateConfigRuleSchema).parse(input));
}

export function parseMcodeBuiltinProviderConfigRules(input: unknown): {
  providers: ProviderConfigMap;
  providerTemplates: ProviderTemplateMap;
} {
  const parsed = builtinProviderConfigRulesSchema.parse(input);
  return {
    providers: createProviderRules(parsed.providerRules),
    providerTemplates: createTemplateRules(parsed.templateRules),
  };
}

export function parsePersonalProviderConfigMap(input: unknown): ProviderConfigMap {
  return createProviderRules(personalProviderConfigRulesSchema.parse(input).providerRules);
}

/** Account 运行时事实仍只有成员及权益；不是磁盘配置规则的第二种格式。 */
export function parseAccountProviderConfigMap(input: unknown): ProviderConfigMap {
  const parsed = z.record(z.string().min(1), accountProviderConfigSchema).parse(input);
  return new ProviderConfigMap(
    Object.entries(parsed).map(([providerId, config]) => [
      providerId,
      createProviderConfig(config),
    ]),
  );
}

export function parseProviderConfig(input: unknown): ProviderConfig {
  return createProviderConfig(providerConfigDataSchema.parse(input));
}

export function parseModelConfig(input: unknown): ModelConfig {
  return createModelConfig(modelConfigDataSchema.parse(input));
}

export function parseMcodeBuiltinModelConfigRules(input: unknown): ModelConfigRules {
  const parsed = builtinModelConfigRulesSchema.parse(input);
  return new ModelConfigRules([
    ...parsed.modelRules.map((rule) => ({
      ...rule,
      type: "model" as const,
      config: createModelConfig(rule.config),
    })),
    ...parsed.modelApiRules.map((rule) => ({
      ...rule,
      type: "model-api" as const,
      config: createModelConfig(rule.config),
    })),
    ...parsed.providerSiteRules.map((rule) => ({
      ...rule,
      type: "provider-site" as const,
      config: createModelConfig(rule.config),
    })),
    ...parsed.templateModelRules.map((rule) => ({
      ...rule,
      type: "template-model" as const,
      config: createModelConfig(rule.config),
    })),
    ...parsed.builtinProviderModelRules.map((rule) => ({
      ...rule,
      type: "provider-model" as const,
      config: createModelConfig(rule.config),
    })),
  ]);
}

/**
 * 把 Mcode 自有模型规则合成进内置规则（docs/builtin-provider-maintenance/mcode-model-rules.md）。
 *
 * 修复原因：运行时取随包与已下载内置配置中 revision 较高者整份使用，上游下发的配置不含
 * google-generative-ai 的参数映射和 Mcode 关心的型号；写进随包文件会被整份替换，放在服务层
 * 又进不了解析链路。因此在内置层快照生成时合成，不写回内置配置文件。
 *
 * 位置：每种规则类型内，紧跟在匹配所有型号的基线之后、上游具体规则之前。
 * 上游对某型号有具体规则时仍以上游为准。只能对未合成过的内置规则调用一次。
 */
export function composeMcodeModelRules(builtin: ModelConfigRules): ModelConfigRules {
  const mcode = getMcodeModelRules();
  const parsed = builtinModelConfigRulesSchema.parse({
    modelRules: mcode.modelRules,
    modelApiRules: mcode.modelApiRules,
    providerSiteRules: [],
    templateModelRules: [],
    builtinProviderModelRules: [],
  });
  const parsedOverrides = builtinModelConfigRulesSchema.parse({
    modelRules: [],
    modelApiRules: mcode.modelApiOverrides ?? [],
    providerSiteRules: [],
    templateModelRules: [],
    builtinProviderModelRules: [],
  });
  const modelAdditions = parsed.modelRules.map((rule) => ({
    ...rule,
    type: "model" as const,
    config: createModelConfig(rule.config),
  }));
  const modelApiAdditions = parsed.modelApiRules.map((rule) => ({
    ...rule,
    type: "model-api" as const,
    config: createModelConfig(rule.config),
  }));
  const modelApiOverrideAdditions = parsedOverrides.modelApiRules.map((rule) => ({
    ...rule,
    type: "model-api" as const,
    config: createModelConfig(rule.config),
  }));
  const rules = [...builtin.rules()];
  insertAfterBaseline(rules, "model", modelAdditions, 0);
  // 没有任何 model-api 规则时，排在全部 model 规则之后，保持“型号 → 协议”的覆盖顺序。
  insertAfterBaseline(rules, "model-api", modelApiAdditions, lastIndexOfType(rules, "model") + 1);
  if (modelApiOverrideAdditions.length > 0) {
    const lastModelApi = lastIndexOfType(rules, "model-api");
    const overrideIndex = lastModelApi >= 0 ? lastModelApi + 1 : lastIndexOfType(rules, "model") + 1;
    rules.splice(overrideIndex, 0, ...modelApiOverrideAdditions);
  }
  return new ModelConfigRules(rules);
}

/** 部分引用本包源码的工程编译目标低于 ES2023，不能用 Array.prototype.findLastIndex。 */
function lastIndexOfType(rules: readonly ModelConfigRule[], type: ModelConfigRule["type"]): number {
  for (let index = rules.length - 1; index >= 0; index -= 1) {
    if (rules[index]!.type === type) return index;
  }
  return -1;
}

type MatchRuleType = "model" | "model-api";

function insertAfterBaseline(
  rules: ModelConfigRule[],
  type: MatchRuleType,
  additions: readonly ModelConfigRule[],
  fallbackIndex: number,
): void {
  // 修复原因：上游 modelApiRules 存在非 catch-all 规则排在 modelMatch==".*" 之前的情况
  // （如 supportsMidConversationSystem）。若按首个非 catch-all 位置插入，Mcode 规则会落到
  // 上游 catch-all 之前并被其覆盖。改为插在同类型最后一个 catch-all 之后。
  let lastCatchAll = -1;
  for (let index = 0; index < rules.length; index += 1) {
    const rule = rules[index]!;
    if (rule.type === type && isCatchAllModelMatch(rule.modelMatch)) {
      lastCatchAll = index;
    }
  }
  const firstSpecific = rules.findIndex(
    (rule) => rule.type === type && !isCatchAllModelMatch(rule.modelMatch),
  );
  const lastOfType = lastIndexOfType(rules, type);
  const index =
    lastCatchAll >= 0
      ? lastCatchAll + 1
      : firstSpecific >= 0
        ? firstSpecific
        : lastOfType >= 0
          ? lastOfType + 1
          : fallbackIndex;
  rules.splice(index, 0, ...additions);
}

export function parsePersonalModelConfigRules(input: unknown): ModelConfigRules {
  const parsed = personalModelConfigRulesSchema.parse(input);
  return new ModelConfigRules([
    ...parsed.providerModelRules.map((rule) => ({
      ...rule,
      type: "provider-model" as const,
      config: createModelConfig(rule.config),
    })),
    ...parsed.manualProviderModelRules.map((rule) => ({
      ...rule,
      type: "manual-provider-model" as const,
      config: createModelConfig(rule.config),
    })),
  ]);
}

function createProviderRules(rules: readonly ProviderConfigRuleData[]): ProviderConfigMap {
  return new ProviderConfigMap(
    rules.map(({ config, ...rule }) => ({
      ...rule,
      config: createProviderConfig(config),
    })),
  );
}

function createTemplateRules(
  rules: readonly ProviderTemplateConfigRuleData[],
): ProviderTemplateMap {
  return new ProviderTemplateMap(
    rules.map((rule) => [
      rule.templateId,
      new ProviderTemplate({ ...rule, config: createProviderConfig(rule.config) }),
    ]),
  );
}

function createProviderConfig(config: z.infer<typeof providerConfigDataSchema>): ProviderConfig {
  return new ProviderConfig({
    ...config,
    access:
      config.access == null
        ? config.access
        : config.access.type !== "zhipu-account"
          ? new ApiKeyAccessConfig(config.access)
          : new ZhipuAccountAccessConfig(config.access),
    api: config.api == null ? config.api : new ProviderApiConfig(config.api),
  });
}

function createModelConfig(config: z.infer<typeof modelConfigDataSchema>): ModelConfig {
  return ModelConfig.fromData(config);
}
