const NUMERAL = "[〇零一二三四五六七八九十百两\\d]+";
const CHINESE_DIGITS = "〇一二三四五六七八九";

const enum Rank {
  Part,
  Chapter,
  Section,
  Article,
  Enumerated,
  Parenthesized,
  Decimal,
  Dotted2,
  Dotted3,
  Dotted4,
}

/** 从高到低排列。文中没有出现的写法不占级别，所以只有“一、”的文档里“一、”就是一级。 */
const PATTERNS: Readonly<Record<Rank, RegExp>> = {
  [Rank.Part]: new RegExp(`^第\\s*(${NUMERAL})\\s*(?:编|篇|卷|部分)`, "u"),
  [Rank.Chapter]: new RegExp(`^第\\s*(${NUMERAL})\\s*章`, "u"),
  [Rank.Section]: new RegExp(`^第\\s*(${NUMERAL})\\s*节`, "u"),
  [Rank.Article]: new RegExp(`^第\\s*(${NUMERAL})\\s*条`, "u"),
  [Rank.Enumerated]: /^([一二三四五六七八九十]{1,3})、/u,
  [Rank.Parenthesized]: /^[（(]([一二三四五六七八九十]{1,3})[）)]/u,
  [Rank.Decimal]: /^(\d{1,2})(?:[.．、]\s*|\s+)(?=[^\d\s.．])/u,
  [Rank.Dotted2]: /^(\d{1,2}[.．]\d{1,2})[.．]?(?=\s|\p{Script=Han})/u,
  [Rank.Dotted3]: /^(\d{1,2}(?:[.．]\d{1,2}){2})[.．]?(?=\s|\p{Script=Han})/u,
  [Rank.Dotted4]: /^(\d{1,2}(?:[.．]\d{1,2}){3})[.．]?(?=\s|\p{Script=Han})/u,
};
/** 写法本身就说明是章节，不需要用编号是否连续来佐证。 */
const EXPLICIT: ReadonlySet<Rank> = new Set([Rank.Part, Rank.Chapter, Rank.Section]);
const RANKS = Object.keys(PATTERNS).map(Number) as Rank[];
const APPENDIX = /^附\s*(?:件|录)\s*(?:[一二三四五六七八九十]+|\d+|[A-Z])?(?:\s|[：:]|$)/u;
const MAX_HEADING_CHARS = 40;

export function parseChineseNumber(text: string): number {
  if (/^\d+$/u.test(text)) return Number(text);
  let total = 0;
  let digit = 0;
  for (const char of text.replaceAll("零", "").replaceAll("两", "二")) {
    if (char === "百" || char === "十") {
      total += (digit || 1) * (char === "百" ? 100 : 10);
      digit = 0;
    } else digit = Math.max(0, CHINESE_DIGITS.indexOf(char));
  }
  return total + digit;
}

/** 目录行带页码，正文句子带句号，都不是标题。 */
function looksLikeHeading(text: string): boolean {
  if (text.includes("\n") || text.length > MAX_HEADING_CHARS) return false;
  if (/。|[；;，,、]$/u.test(text)) return false;
  return !/(?:[.·…]{3,}|\t)\s*\d+$/u.test(text);
}

interface Candidate {
  rank: Rank;
  headingLike: boolean;
}

/** 识别每段开头的编号；弱编号必须从 1 开始连续，“3.5 万元”这类数字不算编号。 */
function findCandidates(paragraphs: readonly string[]): Array<Candidate | null> {
  const last = new Map<string, number>();
  return paragraphs.map((raw) => {
    const text = raw.trim();
    const headingLike = looksLikeHeading(text);
    if (APPENDIX.test(text)) return headingLike ? { rank: Rank.Chapter, headingLike } : null;
    const rank = RANKS.findLast((item) => PATTERNS[item].test(text));
    if (rank === undefined) return null;
    if (EXPLICIT.has(rank)) return headingLike ? { rank, headingLike } : null;
    const parts = PATTERNS[rank].exec(text)![1]!.split(/[.．]/u);
    const number = parseChineseNumber(parts.pop()!);
    const key = `${rank}:${parts.join(".")}`;
    const previous = last.get(key);
    const follows =
      number === 1 || (previous === undefined ? rank === Rank.Article : number === previous + 1);
    if (!follows) return null;
    last.set(key, number);
    return { rank, headingLike };
  });
}

/**
 * 没有标题样式时，按编号写法推断每段的标题级别；不是标题的为 null。
 * 规则保守：同一种弱编号只要有一处是整段正文，就全部不当标题，否则后面的内容会挂到错误的章节下。
 */
export function inferHeadingLevels(paragraphs: readonly string[]): Array<number | null> {
  const candidates = findCandidates(paragraphs);
  const accepted = new Set(
    RANKS.filter((rank) => {
      const same = candidates.filter((candidate) => candidate?.rank === rank);
      if (EXPLICIT.has(rank)) return same.length > 0;
      return same.length > 1 && same.every((candidate) => candidate!.headingLike);
    }),
  );
  // “（一）”和“1.”常用来列举事项，只有上级或下级编号也是标题时才算章节。
  if (!accepted.has(Rank.Enumerated)) accepted.delete(Rank.Parenthesized);
  if (!accepted.has(Rank.Dotted2)) accepted.delete(Rank.Decimal);
  const levels = [...accepted];
  return candidates.map((candidate) =>
    candidate && accepted.has(candidate.rank) ? levels.indexOf(candidate.rank) + 1 : null,
  );
}

/** “第三条 第二款规定的”“第八条、第九条”是在引用别的条款。 */
const ARTICLE_REFERENCE = new RegExp(
  `^[\\s　]*(?:规定的|约定的|所列|所述|所称|第\\s*${NUMERAL}\\s*[款项目]|[、和及或至与]\\s*第)`,
  "u",
);

/** “第三条 ……”这类整段条款：返回条款名，供后面的款、项标明所属条款。 */
export function articleLabel(text: string): { label: string; number: number } | null {
  const match = new RegExp(`^第\\s*(${NUMERAL})\\s*条(?=[\\s　：:、]|$)`, "u").exec(text);
  if (!match || ARTICLE_REFERENCE.test(text.slice(match[0].length))) return null;
  return { label: match[0].replace(/\s+/gu, ""), number: parseChineseNumber(match[1]!) };
}
