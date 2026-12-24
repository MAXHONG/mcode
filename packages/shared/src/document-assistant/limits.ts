/** 界面说明和服务检查用同一份数字。规则见规格第 1 节第 7 条、第 4 节。 */
export const ASSISTANT_LIMITS = {
  /** 一次任务最多改几份、读几份、改几处。 */
  targets: 5,
  documents: 20,
  places: 2_000,
  /** 每张表最多读多少行；筛选结果最多给界面多少行。 */
  gridRows: 20_000,
  shownRows: 1_000,
  /** 只能逐条记录查评论的表，一次最多查几条记录。 */
  commentRows: 100,
  textChars: 10_000,
  /** 同意之后多久没做完要重新出计划。 */
  consentMs: 24 * 60 * 60_000,
  /** 改动前后的内容在本机保存多久。 */
  originalsDays: 30,
  /** “怎么点”多久没核对就不显示步骤。 */
  guideDays: 180,
} as const;
