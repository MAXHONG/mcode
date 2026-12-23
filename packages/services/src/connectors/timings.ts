/** 各种等待时长。只有测试会改，不做成设置。 */
export interface ConnectorsTimings {
  /** 启动后至少等这么久再开始同步，另加最多 1.5 倍的随机时间，避开启动高峰和反复崩溃时的密集请求。 */
  startDelayMs: number;
  /** 隔多久看一次库：别的进程提出的同步请求、退出登录和设置变化。 */
  pollMs: number;
  heartbeatMs: number;
  /** 租约超过这么久没有更新，视为持有者已经退出。要比心跳长得多，机器忙或窗口隐藏时定时器会迟到。 */
  leaseStaleMs: number;
  /** 登录的每一步最多等用户这么久。 */
  loginStepMs: number;
  /** 退出登录时等平台撤销授权的时间。 */
  revokeMs: number;
  /** 一分钟有多长；同步和收消息的间隔、退避、发送后的查询都由它换算。 */
  minuteMs: number;
}

export const DEFAULT_TIMINGS: ConnectorsTimings = {
  startDelayMs: 2_000,
  pollMs: 3_000,
  heartbeatMs: 10_000,
  leaseStaleMs: 45_000,
  loginStepMs: 10 * 60_000,
  revokeMs: 10_000,
  minuteMs: 60_000,
};
