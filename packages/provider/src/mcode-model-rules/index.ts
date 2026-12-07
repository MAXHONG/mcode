import type { McodeModelRulesContract, McodeModelRulesData } from "./contract.js";
import { MCODE_MODEL_RULES } from "./rules.js";

export type {
  McodeModelApiMatchRuleData,
  McodeModelMatchRuleData,
  McodeModelRuleConfigData,
  McodeModelRulesContract,
  McodeModelRulesData,
} from "./contract.js";

const CATCH_ALL_MODEL_MATCH = ".*";

export function getMcodeModelRules(): McodeModelRulesData {
  return MCODE_MODEL_RULES;
}

export function isCatchAllModelMatch(modelMatch: string): boolean {
  return modelMatch === CATCH_ALL_MODEL_MATCH;
}

export const mcodeModelRules: McodeModelRulesContract = Object.freeze({
  getMcodeModelRules,
  isCatchAllModelMatch,
});
