/**
 * 从插件市场过来时，要把等着决定的那一项直接滚到眼前。只用一次；离开“连接”页就作废，
 * 免得以后打开时又抢走焦点。
 */
let requested = false;

export function requestPluginReview(): void {
  requested = true;
}

export function takePluginReviewRequest(): boolean {
  const taken = requested;
  requested = false;
  return taken;
}
