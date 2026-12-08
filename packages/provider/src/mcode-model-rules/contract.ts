/**
 * mcode-model-rules 对外契约：Mcode 自有的模型规则数据。
 *
 * 这里只有纯数据类型，不依赖 Provider 的行为类与 Schema；数据在进入 ModelConfigRules 前
 * 由 Provider 的内置规则 Schema 校验（见 packages/provider/src/config/schema.ts）。
 * 规格：docs/builtin-provider-maintenance/mcode-model-rules.md
 */

/** 稀疏的模型配置片段；字段含义与内置规则的 config 相同，未写的字段沿用前序规则。 */
export interface McodeModelRuleConfigData {
  readonly properties?: {
    readonly contextWindow?: number;
    readonly inputFormat?: {
      readonly supportsImage?: boolean;
      readonly supportsVideo?: boolean;
      readonly supportsPdf?: boolean;
    };
  };
  readonly optionSpecs?: {
    readonly reasoningLevel?: {
      /** 按强度从低到高排列。 */
      readonly values?: readonly string[];
      readonly map?: string;
    };
    readonly maxOutputTokens?: {
      readonly max?: number;
      readonly map?: string;
    };
  };
}

/** 与协议无关的型号规则。modelMatch 是整串匹配的正则，匹配时忽略大小写。 */
export interface McodeModelMatchRuleData {
  readonly modelMatch: string;
  readonly config: McodeModelRuleConfigData;
}

/** 只在指定协议下生效的型号规则。apiTypeMatch 是整串匹配的正则。 */
export interface McodeModelApiMatchRuleData extends McodeModelMatchRuleData {
  readonly apiTypeMatch: string;
}

export interface McodeModelRulesData {
  /** 规则内容变化时递增；进入内置层快照的 revision，使派生快照失效。 */
  readonly revision: number;
  readonly modelRules: readonly McodeModelMatchRuleData[];
  readonly modelApiRules: readonly McodeModelApiMatchRuleData[];
  /**
   * 位于所有上游 model-api 规则之后、个人规则之前的最小补丁规则。
   * 仅用于修复上游具体规则中已确认的协议缺陷（例如 Claude adaptive thinking 缺少 display）。
   */
  readonly modelApiOverrides?: readonly McodeModelApiMatchRuleData[];
}

export interface McodeModelRulesContract {
  /**
   * 返回 Mcode 自有模型规则。纯函数、无 IO、结果冻结；每次调用返回同一份数据。
   * 调用方负责 Schema 校验与合成顺序，本模块不决定规则何时生效。
   */
  getMcodeModelRules(): McodeModelRulesData;
  /** 判断 modelMatch 是否为匹配所有型号的基线写法；合成位置与“已匹配”判定共用。 */
  isCatchAllModelMatch(modelMatch: string): boolean;
}
