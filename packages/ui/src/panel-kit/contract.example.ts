import type { ServiceOverviewState } from "./contract.js";

/** 示例：读不到概况时按没有内容处理。 */
export function overviewOr<Overview, Code>(
  state: ServiceOverviewState<Overview, Code>,
  fallback: Overview,
): Overview {
  return state.status === "ready" ? state.overview : fallback;
}
