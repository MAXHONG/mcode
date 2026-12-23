import type { IBroadcastService } from "@mcode/services";

const REFRESH_INTERVAL_MS = 250;

/**
 * 广播只表示“请重新读取”。整理时每读完一块就广播一次，这里合并成固定间隔内的一次重读；
 * 用固定间隔而不是重新计时，持续广播时画面也会更新。
 * 电脑休眠或网页断线期间的广播会丢，回到页面时补读一次。
 */
export function subscribeLibraryChanges(
  broadcast: IBroadcastService,
  channel: string,
  refresh: () => void,
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = () => {
    timer ??= setTimeout(() => {
      timer = null;
      refresh();
    }, REFRESH_INTERVAL_MS);
  };
  const subscription = broadcast.onMessage((event) => {
    if (event.channel === channel) schedule();
  });
  const handleVisibility = () => {
    if (document.visibilityState === "visible") schedule();
  };
  document.addEventListener("visibilitychange", handleVisibility);
  return () => {
    if (timer !== null) clearTimeout(timer);
    subscription.dispose();
    document.removeEventListener("visibilitychange", handleVisibility);
  };
}
