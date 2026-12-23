import type { IBroadcastService } from "@mcode/services";

const DEFAULT_INTERVAL_MS = 250;

/**
 * 广播只表示“请重新读取”。后台处理时会连续广播，这里合并成固定间隔内的一次重读；
 * 用固定间隔而不是重新计时，持续广播时画面也会更新。
 * 电脑休眠或网页断线期间的广播会丢，回到页面时补读一次。
 */
export function subscribeServiceChanges(
  broadcast: IBroadcastService,
  channel: string,
  refresh: () => void,
  /** 读取代价大、又不必马上看到时放慢。 */
  intervalMs = DEFAULT_INTERVAL_MS,
): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const schedule = () => {
    timer ??= setTimeout(() => {
      timer = null;
      refresh();
    }, intervalMs);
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

/**
 * 手机远控等连接没有开放这个频道：桌面 Host 不认识它，RPC 以 `name: "Unknown channel"` 失败
 * （packages/rpc/src/channelServer.ts）；Linux 服务端用空对象盖住它，报错是
 * proxyMethodNotFoundMessage（packages/rpc/src/proxy-channel.ts）。两种都当作没有这个功能。
 */
export function isServiceChannelUnavailable(error: unknown, channelName: string): boolean {
  if (!error || typeof error !== "object") return false;
  const { name, message } = error as { name?: unknown; message?: unknown };
  return (
    name === "Unknown channel" ||
    (typeof message === "string" &&
      (message.includes(`Channel name '${channelName}`) ||
        message.startsWith("Method not found: ")))
  );
}
