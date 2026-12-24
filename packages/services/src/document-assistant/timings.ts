/** 各种等待时长。只有测试会改，不做成设置。 */
export interface AssistantTimings {
  heartbeatMs: number;
  /** 心跳超过这么久没有更新，做任务的进程就算已经退出。 */
  claimStaleMs: number;
  /** 说不清有没有写进去时，隔多久各核对一次。 */
  recheckDelaysMs: readonly number[];
  /** 限流在这么久以内能再试的，等一等；更久就停下。 */
  shortWaitMs: number;
  /** 用户点了停止以后，手上这一次平台请求最多再等多久。 */
  stopGraceMs: number;
  /** 一次任务最多做多久，不算等用户的时间。 */
  workLimitMs: number;
  /** 多久清理一次过期的原值，并对照一次账号名单。 */
  cleanupMs: number;
}

export const DEFAULT_TIMINGS: AssistantTimings = {
  heartbeatMs: 10_000,
  claimStaleMs: 2 * 60_000,
  recheckDelaysMs: [2_000, 5_000, 15_000],
  shortWaitMs: 10_000,
  stopGraceMs: 60_000,
  workLimitMs: 30 * 60_000,
  cleanupMs: 10 * 60_000,
};
