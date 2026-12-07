/**
 * mcode-model-rules 标准调用示例：读取规则数据，按协议筛出要合成的规则。
 * 真实的合成与 Schema 校验在 packages/provider/src/config/schema.ts。
 */
import type { McodeModelRulesContract } from "./contract.js";

export function exampleMcodeModelRules(contract: McodeModelRulesContract): readonly string[] {
  const rules = contract.getMcodeModelRules();
  return rules.modelApiRules
    .filter((rule) => !contract.isCatchAllModelMatch(rule.modelMatch))
    .map((rule) => `${rule.apiTypeMatch}:${rule.modelMatch}`);
}
