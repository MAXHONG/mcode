import { isPrivateQuerySource } from "./index.js";

/** 示例：写诊断记录之前先问一句。 */
export function exampleMayRecordRequest(querySource: string): boolean {
  return !isPrivateQuerySource(querySource);
}
