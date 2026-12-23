import type { MessageProgress, MessageRange } from "./messages.js";

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
/** 平台上的消息可能晚一点才查得到，每次都往前重叠一段；收件箱按消息 id 去重。 */
const OVERLAP_MS = 10 * MINUTE_MS;
const FIRST_DAYS = 3;
const LONGEST_GAP_DAYS = 7;
/** 电脑的钟平时差几秒，双系统、时区设错时差几个小时。往后多读一天，钟慢也马上收得到。 */
const CLOCK_BEHIND_MS = DAY_MS;

export interface UnreadRanges {
  /** 从早到晚，每段最多一天的新内容。最后一段的结尾在现在之后。 */
  ranges: MessageRange[];
  /** 从这里到第一段之间太久远，不去读。 */
  skippedFrom: number | null;
}

/**
 * 从哪里接着读。从读到的最后一条消息接着读，那是平台的钟；照电脑的钟接着读，钟快的时候会漏掉
 * 平台刚收到的消息，一直不知道。电脑的钟只用来算停了多久。
 */
export function unreadRanges(progress: MessageProgress | null, now: number): UnreadRanges {
  const { completeUntil, lastMessageAt } = progress ?? { completeUntil: now, lastMessageAt: null };
  // 还没有读到过消息，只有电脑的钟可以依据，和第一次一样往前几天；记的时间在以后，说明钟调回来过。
  const resumeAt =
    lastMessageAt === null
      ? Math.min(completeUntil, now) - FIRST_DAYS * DAY_MS
      : lastMessageAt - OVERLAP_MS;
  const earliest = now - LONGEST_GAP_DAYS * DAY_MS;
  const skipped = Math.max(completeUntil, resumeAt) < earliest;
  const from = skipped ? earliest : resumeAt;

  const ranges: MessageRange[] = [];
  let start = from;
  // 已经读过、后来没有消息的那一段，和后面的一起读，不多花请求。
  const readUntil = progress ? Math.min(completeUntil, now) : from;
  for (let to = Math.max(from, readUntil) + DAY_MS; to < now; to += DAY_MS) {
    ranges.push({ from: start, to });
    start = to;
  }
  ranges.push({ from: start, to: Math.max(now, lastMessageAt ?? now) + CLOCK_BEHIND_MS });
  return { ranges, skippedFrom: skipped ? completeUntil : null };
}
