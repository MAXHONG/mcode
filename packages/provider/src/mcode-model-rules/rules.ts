import type {
  McodeModelApiMatchRuleData,
  McodeModelMatchRuleData,
  McodeModelRulesData,
} from "./contract.js";

const GOOGLE_GENERATIVE_AI_API_TYPE = "google-generative-ai";
const ANTHROPIC_MESSAGES_API_TYPE = "anthropic-messages";
/** 兼容 `models/gemini-…`、`google/gemini-…` 等带路径前缀的型号写法。 */
const OPTIONAL_PATH_PREFIX = "(?:.*/)?";
const SAME_SEGMENT_SUFFIX = "[^/]*";

/** Gemini 同步输出上限；百万长输出是另一种执行方式，不写入这里。 */
const GEMINI_CONTEXT_WINDOW = 1_048_576;
const GEMINI_MAX_OUTPUT_TOKENS = 65_536;

const GOOGLE_MAX_OUTPUT_TOKENS_MAP = '{"generationConfig": {"maxOutputTokens": maxOutputTokens}}';
/** Google Gemini 默认不回传思考摘要，必须显式设置 includeThoughts: true 才能在界面展示思考过程。 */
const GOOGLE_THINKING_LEVEL_MAP =
  '{"generationConfig": {"thinkingConfig": {"thinkingLevel": reasoningLevel, "includeThoughts": true}}}';
/** Gemini 2.5 不发送 thinkingLevel，但开启思考时显式打开 includeThoughts 以展示思考过程。 */
const GOOGLE_GEMINI_25_THOUGHTS_MAP =
  'reasoningLevel == "disabled" ? {} : {"generationConfig": {"thinkingConfig": {"includeThoughts": true}}}';
/**
 * Anthropic Claude 4.7/4.8/5/5.5 等 adaptive thinking 模型默认 display 为 "omitted"（省略思考文本）。
 * 显式声明 display: "summarized" 让客户端能展示思考过程；仅限定给 Claude adaptive 型号，避免影响第三方兼容模型。
 */
const ANTHROPIC_CLAUDE_ADAPTIVE_THINKING_MAP =
  'reasoningLevel == "disabled" ? {"thinking": {"type": "disabled"}} : {"thinking": {"type": "adaptive", "display": "summarized"}, "output_config": {"effort": reasoningLevel == "enabled" ? "high" : reasoningLevel}}';

const modelRules: readonly McodeModelMatchRuleData[] = [
  {
    modelMatch: `${OPTIONAL_PATH_PREFIX}gemini-[0-9]${SAME_SEGMENT_SUFFIX}`,
    config: {
      properties: {
        contextWindow: GEMINI_CONTEXT_WINDOW,
        inputFormat: { supportsImage: true, supportsVideo: true, supportsPdf: true },
      },
      optionSpecs: { maxOutputTokens: { max: GEMINI_MAX_OUTPUT_TOKENS } },
    },
  },
  {
    // 上下文与输出上限没有官方依据，保持基线值，只声明图片输入。
    modelMatch: `${OPTIONAL_PATH_PREFIX}(?:hy-latest|hy-flash-latest|qwen-max-latest|qwen-max-flash-latest)`,
    config: { properties: { inputFormat: { supportsImage: true } } },
  },
];

function googleThinkingLevelRule(
  models: string,
  values: readonly string[],
): McodeModelApiMatchRuleData {
  return {
    modelMatch: `${OPTIONAL_PATH_PREFIX}${models}`,
    apiTypeMatch: GOOGLE_GENERATIVE_AI_API_TYPE,
    config: { optionSpecs: { reasoningLevel: { values, map: GOOGLE_THINKING_LEVEL_MAP } } },
  };
}

const modelApiRules: readonly McodeModelApiMatchRuleData[] = [
  {
    modelMatch: ".*",
    apiTypeMatch: GOOGLE_GENERATIVE_AI_API_TYPE,
    config: { optionSpecs: { maxOutputTokens: { map: GOOGLE_MAX_OUTPUT_TOKENS_MAP } } },
  },
  // Gemini 2.5：不发送 thinkingLevel，开启思考时请求返回思考摘要（includeThoughts: true）。
  {
    modelMatch: `${OPTIONAL_PATH_PREFIX}gemini-2\\.5${SAME_SEGMENT_SUFFIX}`,
    apiTypeMatch: GOOGLE_GENERATIVE_AI_API_TYPE,
    config: {
      optionSpecs: {
        reasoningLevel: {
          values: ["disabled", "enabled"],
          map: GOOGLE_GEMINI_25_THOUGHTS_MAP,
        },
      },
    },
  },
  // 后面的规则覆盖前面的：先给 Gemini 3 及以上的保守档位，再按官方档位表细化。
  googleThinkingLevelRule(`gemini-(?:[3-9]|[1-9][0-9])(?:[.-]${SAME_SEGMENT_SUFFIX})?`, [
    "low",
    "high",
  ]),
  googleThinkingLevelRule(
    `(?:gemini-4-(?:carbon|argon)|gemini-3\\.8-flash|gemini-3\\.1-pro)${SAME_SEGMENT_SUFFIX}`,
    ["low", "medium", "high"],
  ),
  googleThinkingLevelRule(
    `(?:gemini-3\\.6-flash|gemini-3\\.5-flash-lite|gemini-3\\.1-flash-lite|gemini-3-flash)${SAME_SEGMENT_SUFFIX}`,
    ["minimal", "low", "medium", "high"],
  ),
  googleThinkingLevelRule(`gemini-4-(?:neon|hydrogen)${SAME_SEGMENT_SUFFIX}`, [
    "low",
    "medium",
    "high",
    "xhigh",
  ]),
];

const modelApiOverrides: readonly McodeModelApiMatchRuleData[] = [
  // 上游 Gemini 4 的具体映射会覆盖前面合成的 includeThoughts。只修正遗漏摘要的
  // generateContent 映射，保留各型号原有的档位和用户显式覆盖。
  {
    modelMatch: `${OPTIONAL_PATH_PREFIX}gemini-4-(?:carbon|neon|hydrogen|argon)${SAME_SEGMENT_SUFFIX}`,
    apiTypeMatch: GOOGLE_GENERATIVE_AI_API_TYPE,
    config: { optionSpecs: { reasoningLevel: { map: GOOGLE_THINKING_LEVEL_MAP } } },
  },
  // Claude 4.6/4.7/4.8/5/5.5 等支持 adaptive thinking 的型号显式开启 display: "summarized"，
  // 覆盖上游具体规则里遗漏的 display 字段，避免新版 Anthropic 模型默认 omitted 看不到思考过程。
  {
    modelMatch: `${OPTIONAL_PATH_PREFIX}claude-(?:opus-(?:4[.-][6-9]|[5-9])|sonnet-(?:4[.-][6-9]|[5-9])|(?:fable|mythos)-[5-9])${SAME_SEGMENT_SUFFIX}`,
    apiTypeMatch: ANTHROPIC_MESSAGES_API_TYPE,
    config: {
      optionSpecs: {
        reasoningLevel: {
          map: ANTHROPIC_CLAUDE_ADAPTIVE_THINKING_MAP,
        },
      },
    },
  },
];

export const MCODE_MODEL_RULES: McodeModelRulesData = Object.freeze({
  revision: 3,
  modelRules: Object.freeze(modelRules),
  modelApiRules: Object.freeze(modelApiRules),
  modelApiOverrides: Object.freeze(modelApiOverrides),
});
