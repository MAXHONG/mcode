export const INBOX_LIMITS = {
  /** 飞书一条文本消息可以更长，钉钉没有公布；按两边都稳妥的长度限制。 */
  maxSendChars: 4_000,
  maxInstructionChars: 500,
  maxQueryChars: 100,
  maxAutoReplyChars: 500,
  maxAutoReplyRules: 20,
  maxKeywords: 20,
  /** 界面一次读多少事项、多少条消息。 */
  pageSize: 50,
  /** 一条消息在界面上最多显示这么多字，全文到平台里看。 */
  maxMessageChars: 8_000,
  /** 手动摘要一次最多覆盖多久。 */
  maxDigestDays: 7,
  minDailyRequests: 10,
  maxDailyRequests: 5_000,
  minIntervalHours: 1,
  maxIntervalHours: 7 * 24,
} as const;

/** 没有把握、要用户填写的地方，写成【几号能给】。 */
const BLANK = /【[^【】\n]{0,40}】/gu;

/** 每一处的位置，end 不含；界面用来高亮和定位。 */
export function findBlanks(text: string): Array<{ start: number; end: number; text: string }> {
  return [...text.matchAll(BLANK)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
    text: match[0],
  }));
}

export function hasBlanks(text: string): boolean {
  return findBlanks(text).length > 0;
}
