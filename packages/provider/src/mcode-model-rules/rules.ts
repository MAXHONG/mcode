import type {
  McodeModelApiMatchRuleData,
  McodeModelMatchRuleData,
  McodeModelRulesData,
} from "./contract.js";

const GOOGLE_GENERATIVE_AI_API_TYPE = "google-generative-ai";
/** 兼容 `models/gemini-…`、`google/gemini-…` 等带路径前缀的型号写法。 */
const OPTIONAL_PATH_PREFIX = "(?:.*/)?";
const SAME_SEGMENT_SUFFIX = "[^/]*";

/** Gemini 同步输出上限；百万长输出是另一种执行方式，不写入这里。 */
const GEMINI_CONTEXT_WINDOW = 1_048_576;
const GEMINI_MAX_OUTPUT_TOKENS = 65_536;

const GOOGLE_MAX_OUTPUT_TOKENS_MAP = '{"generationConfig": {"maxOutputTokens": maxOutputTokens}}';
const GOOGLE_THINKING_LEVEL_MAP =
  '{"generationConfig": {"thinkingConfig": {"thinkingLevel": reasoningLevel}}}';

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
  // 后面的规则覆盖前面的：先给 Gemini 3 及以上的保守档位，再按官方档位表细化。
  // Gemini 2.x 不在此列：generateContent 是否接受 thinkingLevel 没有依据，沿用基线不发送思考参数。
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

export const MCODE_MODEL_RULES: McodeModelRulesData = Object.freeze({
  revision: 1,
  modelRules: Object.freeze(modelRules),
  modelApiRules: Object.freeze(modelApiRules),
});
