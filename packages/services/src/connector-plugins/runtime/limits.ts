import type { ConnectorProtocolLimits } from "@mcode/shared";

export const PROTOCOL_LIMITS: ConnectorProtocolLimits = {
  maxLineBytes: 8_388_608,
  maxPageItems: 200,
  maxFileBytes: 104_857_600,
};

/**
 * 一个连接器进程最多占这么多内存。JavaScript 的堆另有上限（见 childProcess.ts），再加上最大的一个
 * 文件、它的几份副本和 Node 自己用的，正常的到不了这里。
 */
export const MAX_MEMORY_MB = 768;

/** 各种等待时长。只有测试会改，不做成设置。 */
export interface RuntimeTimings {
  initializeMs: number;
  /** 普通调用最多等这么久；连接器可能要翻几十次平台接口。 */
  callMs: number;
  /** 打开一篇文档，可能要下载大文件。 */
  openMs: number;
  /** 发送的结果超过这么久没有回来，就按不确定处理。 */
  sendMs: number;
  /** 刷新令牌时占着锁的最长时间。 */
  leaseMs: number;
  /** 隔多久问一次还在不在；连续三次没有回应就结束它。 */
  pingMs: number;
  /** 隔多久看一次它占了多少内存。 */
  memoryMs: number;
  /** 请它自己退出之后，最多等这么久。 */
  shutdownMs: number;
  /** 退出程序时最多等这么久，之后强制结束。 */
  disposeMs: number;
  /** 账号的进程闲置这么久就收回，用到时再启动；正在接收消息的不收。 */
  idleMs: number;
  crashWindowMs: number;
  /** 反复出错被停下以后，隔多久再试。 */
  cooldownMs: number;
  /** 接收消息的订阅断开后，第一次隔多久重连，之后加倍。 */
  watchRetryMs: number;
}

export const DEFAULT_TIMINGS: RuntimeTimings = {
  initializeMs: 15_000,
  callMs: 120_000,
  openMs: 300_000,
  sendMs: 60_000,
  leaseMs: 60_000,
  pingMs: 15_000,
  // Linux 上只是读一个小文件；macOS 上要启动一次 ps。
  memoryMs: process.platform === "linux" ? 500 : 5_000,
  shutdownMs: 1_500,
  disposeMs: 200,
  idleMs: 5 * 60_000,
  crashWindowMs: 5 * 60_000,
  cooldownMs: 30 * 60_000,
  watchRetryMs: 1_000,
};
