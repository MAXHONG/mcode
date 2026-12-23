/**
 * 时区设错或双系统时，本机的钟会和平台差几个小时。向平台要“到现在为止”或“这之前”的内容时，都多要
 * 一天，和定时收取一样；否则钟快了、慢了都会漏掉刚来的，还以为没有。
 */
export const CLOCK_ERROR_MS = 24 * 60 * 60_000;

/** 各种等待时长。只有测试会改，不做成设置。 */
export interface InboxTimings {
  /** 从开始发送到平台给出结果；到时间还没有结果就是“不确定”。 */
  sendTimeoutMs: number;
  /** 一秒有多长；问智能体之后隔多久查一次回复、最多等多久都由它换算。 */
  agentSecondMs: number;
}

export const DEFAULT_TIMINGS: InboxTimings = {
  sendTimeoutMs: 60_000,
  agentSecondMs: 1_000,
};
