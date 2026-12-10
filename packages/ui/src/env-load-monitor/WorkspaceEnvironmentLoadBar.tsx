import { useCallback, useEffect, useState } from "react";
import { Activity, Cpu, Eye, EyeOff, MemoryStick, Server } from "lucide-react";
import { isProxyMethodNotFoundError } from "@mcode/rpc";
import type { SystemEnvironmentLoad } from "@mcode/shared";
import { cn } from "@/components/lib/utils.js";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card.js";
import { useServices } from "@/hooks/useServices.js";
import { useMcodeIntl } from "@/i18n/IntlProvider.js";
import { logger } from "@/logger.js";
import type { WorkspaceEnvironmentLoadBarProps } from "./contract.js";

const ENV_LOAD_POLL_MS = 5_000;
const ENV_LOAD_PREF_KEY = "mcode:env-load-monitor-enabled";
/** 首次探测临时失败后的退避：30s 起翻倍，最长 5 分钟（见 docs/env-load-monitor spec）。 */
const ENV_LOAD_RETRY_BASE_MS = 30_000;
const ENV_LOAD_RETRY_MAX_MS = 5 * 60_000;

function isLoadDisplayEquivalent(prev: SystemEnvironmentLoad | null, next: SystemEnvironmentLoad): boolean {
  if (!prev) return false;
  return (
    prev.environmentKind === next.environmentKind &&
    prev.cpuCores === next.cpuCores &&
    Math.round(prev.cpuPercent) === Math.round(next.cpuPercent) &&
    Math.round(prev.memoryPercent) === Math.round(next.memoryPercent) &&
    formatBytesCompact(prev.memoryUsedBytes) === formatBytesCompact(next.memoryUsedBytes) &&
    formatBytesCompact(prev.memoryTotalBytes) === formatBytesCompact(next.memoryTotalBytes) &&
    prev.cpuModel === next.cpuModel &&
    prev.memoryType === next.memoryType &&
    prev.memorySpeedMhz === next.memorySpeedMhz
  );
}

function formatBytesCompact(bytes: number): string {
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb >= 10 ? gb.toFixed(0) : gb.toFixed(1)}G`;
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))}M`;
}

function getLoadBarToneClass(percent: number): string {
  if (percent >= 85) return "bg-destructive";
  if (percent >= 60) return "bg-amber-500";
  return "bg-emerald-500";
}

function getRetryDelayMs(failureCount: number): number {
  return Math.min(ENV_LOAD_RETRY_MAX_MS, ENV_LOAD_RETRY_BASE_MS * 2 ** Math.max(0, failureCount - 1));
}

function readEnvLoadEnabledPreference(): boolean {
  try {
    return globalThis.localStorage?.getItem(ENV_LOAD_PREF_KEY) !== "0";
  } catch {
    return true;
  }
}

export function WorkspaceEnvironmentLoadBar({
  isRemote,
  workspaceIdentity,
  workspacePath,
}: WorkspaceEnvironmentLoadBarProps) {
  const { intl } = useMcodeIntl();
  const { systemService } = useServices();
  const [enabled, setEnabled] = useState<boolean>(readEnvLoadEnabledPreference);
  const [load, setLoad] = useState<SystemEnvironmentLoad | null>(null);
  // 修复原因（2026-12-10）：旧实现首次采样失败即永久 unsupported，切换工作区或 systemService
  // 也不重试，旧远端缺方法或一次网络抖动都会让负载条在整个会话中消失。现在 unsupported 记录
  // 「哪个探测键被判定为不支持」，键变化后自动失效；只有 Method not found 才算不支持。
  const probeKey = workspaceIdentity?.trim() || workspacePath || "";
  const [unsupportedFor, setUnsupportedFor] = useState<{
    service: unknown;
    key: string;
  } | null>(null);
  const unsupported =
    unsupportedFor !== null &&
    unsupportedFor.service === systemService &&
    unsupportedFor.key === probeKey;

  const toggleEnabled = useCallback(() => {
    setEnabled((prev) => {
      const next = !prev;
      try {
        globalThis.localStorage?.setItem(ENV_LOAD_PREF_KEY, next ? "1" : "0");
      } catch {
        // 忽略存储受限环境
      }
      return next;
    });
  }, []);

  useEffect(() => {
    // 探测键或服务实例变化：丢弃上一个工作区的数据，重新探测。
    setLoad(null);
  }, [probeKey, systemService]);

  useEffect(() => {
    if (!enabled || unsupported) {
      return;
    }
    if (typeof systemService?.getEnvironmentLoad !== "function") {
      setUnsupportedFor({ service: systemService, key: probeKey });
      return;
    }
    let cancelled = false;
    let hasLoaded = false;
    let failureCount = 0;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryDue = false;

    const isWindowActive = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return false;
      if (typeof document !== "undefined" && typeof document.hasFocus === "function" && !document.hasFocus()) {
        return false;
      }
      return true;
    };

    const stopPolling = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };

    const clearRetry = () => {
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const startPolling = () => {
      if (pollTimer || retryTimer || retryDue) return;
      void sample();
      pollTimer = setInterval(() => void sample(), ENV_LOAD_POLL_MS);
    };

    const scheduleRetry = () => {
      stopPolling();
      clearRetry();
      const delayMs = getRetryDelayMs(failureCount);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (cancelled) return;
        if (isWindowActive()) {
          startPolling();
        } else {
          // 到点时窗口不活跃：等窗口重新激活再采样，不在后台消耗。
          retryDue = true;
        }
      }, delayMs);
    };

    async function sample() {
      if (cancelled || !isWindowActive()) {
        return;
      }
      try {
        const next = await systemService.getEnvironmentLoad();
        if (cancelled) return;
        hasLoaded = true;
        failureCount = 0;
        setLoad((prev) => (isLoadDisplayEquivalent(prev, next) ? prev : next));
      } catch (error) {
        if (cancelled) return;
        if (isProxyMethodNotFoundError(error, "getEnvironmentLoad")) {
          // 对端（旧版 Host / 远端）明确不认识该方法：仅对当前探测键隐藏。
          stopPolling();
          setUnsupportedFor({ service: systemService, key: probeKey });
          return;
        }
        if (hasLoaded) {
          // 已有数据时的单次失败：保留上一次数据，下一个轮询周期照常重试。
          return;
        }
        failureCount += 1;
        logger.debug("[env-load-monitor] probe failed, retry scheduled", {
          failureCount,
          retryInMs: getRetryDelayMs(failureCount),
          error: error instanceof Error ? error.message : String(error),
        });
        scheduleRetry();
      }
    }

    const syncPollingWithActivity = () => {
      if (isWindowActive()) {
        if (retryDue) {
          retryDue = false;
        }
        startPolling();
      } else {
        stopPolling();
      }
    };

    syncPollingWithActivity();
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", syncPollingWithActivity);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("focus", syncPollingWithActivity);
      window.addEventListener("blur", syncPollingWithActivity);
    }

    return () => {
      cancelled = true;
      stopPolling();
      clearRetry();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", syncPollingWithActivity);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", syncPollingWithActivity);
        window.removeEventListener("blur", syncPollingWithActivity);
      }
    };
  }, [enabled, probeKey, systemService, unsupported]);

  if (unsupported) return null;

  const envLabel = (() => {
    if (!load) return intl.formatMessage({ id: "envLoadMonitor.label.default" });
    if (load.environmentKind === "docker") {
      return intl.formatMessage({
        id: isRemote ? "envLoadMonitor.label.remoteDocker" : "envLoadMonitor.label.docker",
      });
    }
    if (load.environmentKind === "sandbox") {
      return intl.formatMessage({
        id: isRemote ? "envLoadMonitor.label.remoteSandbox" : "envLoadMonitor.label.sandbox",
      });
    }
    return intl.formatMessage({
      id: isRemote ? "envLoadMonitor.label.remoteHost" : "envLoadMonitor.label.local",
    });
  })();

  if (!enabled) {
    return (
      <div className="flex items-center justify-between rounded-lg border border-border/60 bg-background/40 px-2.5 py-1 text-[11px] text-foreground-subtle">
        <span className="flex items-center gap-1.5">
          <Activity className="size-3 opacity-70" aria-hidden="true" />
          {intl.formatMessage({ id: "envLoadMonitor.paused" })}
        </span>
        <button
          type="button"
          onClick={toggleEnabled}
          className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-foreground-subtle hover:bg-hover hover:text-foreground"
          title={intl.formatMessage({ id: "envLoadMonitor.enable" })}
        >
          <Eye className="size-3" aria-hidden="true" />
        </button>
      </div>
    );
  }

  if (!load) return null;

  const memorySpecText = [
    load.memoryType,
    load.memorySpeedMhz ? `${load.memorySpeedMhz} MHz` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <HoverCard openDelay={180} closeDelay={100}>
      <HoverCardTrigger asChild>
        <div
          className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-background/40 px-2.5 py-2 text-[11px] transition-colors hover:border-border"
          data-testid="workspace-env-load-bar"
        >
          <div className="flex items-center justify-between gap-2 text-foreground-subtle">
            <span className="flex min-w-0 items-center gap-1.5 truncate font-medium text-foreground/85">
              <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" aria-hidden="true" />
              <span className="truncate">{envLabel}</span>
              <span className="truncate text-[10px] text-foreground-subtle">({load.cpuCores}C)</span>
            </span>
            <button
              type="button"
              onClick={toggleEnabled}
              className="inline-flex shrink-0 items-center rounded p-0.5 text-foreground-subtle hover:bg-hover hover:text-foreground"
              title={intl.formatMessage({ id: "envLoadMonitor.pause" })}
            >
              <EyeOff className="size-3" aria-hidden="true" />
            </button>
          </div>
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2 text-[10.5px]">
              <span className="text-foreground-subtle">CPU</span>
              <span className="font-mono tabular-nums text-foreground/90">
                {load.cpuPercent.toFixed(0)}%
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className={cn(
                  "h-full rounded-full transition-[width] duration-500 ease-out",
                  getLoadBarToneClass(load.cpuPercent),
                )}
                style={{ width: `${Math.min(100, Math.max(2, load.cpuPercent))}%` }}
              />
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2 text-[10.5px]">
              <span className="text-foreground-subtle">
                {intl.formatMessage({ id: "envLoadMonitor.memoryShort" })}
              </span>
              <span className="font-mono tabular-nums text-foreground/90">
                {load.memoryPercent.toFixed(0)}% ({formatBytesCompact(load.memoryUsedBytes)}/
                {formatBytesCompact(load.memoryTotalBytes)})
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className={cn(
                  "h-full rounded-full transition-[width] duration-500 ease-out",
                  getLoadBarToneClass(load.memoryPercent),
                )}
                style={{ width: `${Math.min(100, Math.max(2, load.memoryPercent))}%` }}
              />
            </div>
          </div>
        </div>
      </HoverCardTrigger>
      <HoverCardContent side="right" align="end" className="w-72 p-3 text-ui-xs">
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2 border-b border-border/60 pb-2">
            <span className="flex items-center gap-1.5 font-semibold text-foreground">
              <Server className="size-3.5 text-foreground-subtle" aria-hidden="true" />
              {envLabel}
            </span>
            <span className="truncate font-mono text-[10.5px] text-foreground-subtle">
              {load.platform}
              {load.arch ? `/${load.arch}` : ""}
            </span>
          </div>
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-1.5 font-medium text-foreground">
              <Cpu className="size-3.5 text-foreground-subtle" aria-hidden="true" />
              <span>{load.cpuModel ?? "CPU"}</span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-foreground-subtle">
              <span>
                {intl.formatMessage({ id: "envLoadMonitor.cpuCores" }, { count: load.cpuCores })}
                {load.cpuSpec ? ` · ${load.cpuSpec}` : ""}
              </span>
              <span className="font-mono tabular-nums text-foreground/90">
                {load.cpuPercent.toFixed(1)}%
                {load.loadAvg1m !== undefined ? ` · load ${load.loadAvg1m.toFixed(2)}` : ""}
              </span>
            </div>
          </div>
          <div className="flex flex-col gap-1">
            <div className="flex items-center justify-between gap-2 font-medium text-foreground">
              <span className="flex items-center gap-1.5">
                <MemoryStick className="size-3.5 text-foreground-subtle" aria-hidden="true" />
                <span>{intl.formatMessage({ id: "envLoadMonitor.memory" })}</span>
              </span>
              <span className="font-mono tabular-nums text-[11px] text-foreground/90">
                {formatBytesCompact(load.memoryUsedBytes)} /{" "}
                {formatBytesCompact(load.memoryTotalBytes)} ({load.memoryPercent.toFixed(1)}%)
              </span>
            </div>
            {memorySpecText ? (
              <div className="text-[11px] text-foreground-subtle">{memorySpecText}</div>
            ) : null}
          </div>
          <div className="truncate border-t border-border/60 pt-1.5 font-mono text-[10px] text-foreground-subtle">
            {load.hostname}
          </div>
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}
