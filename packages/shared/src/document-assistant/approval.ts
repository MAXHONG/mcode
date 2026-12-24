/** 只表示同意的词。“对了”是想起别的事，“行了”“好了”是叫停或问做完没有，都不算。 */
const AGREE =
  "(?:好[的啊呀吧嘞]?|行[的啊呀吧]?|可以[的啊呀了]?|嗯+|对的?|是的?|同意|确认|确定|没有?问题|没意见|没毛病|👌|👍)";
/** 叫它动手的话。结尾是“了”的多半在问改完没有，只认“可以开始了”这一种。 */
const VERB = "(?:改|做|办|来|弄|搞|执行|处理|开始改?|继续|接着[改做来])";
const DO = `(?:可以${VERB}了|[你您就都去请那]*(?:直接)?(?:这么|这样|[按照](?:这个|计划|你说的|您说的))?${VERB}(?:一下)?[吧啦呀]?)`;
const LIKE_THIS = "(?:就是?这样吧?|就这么[定着办][了吧]?)";
const POLITE = "(?:谢谢[你您]?|谢了|多谢|感谢|麻烦[你您]?了?|辛苦[你您]?了?)";
const CHINESE = new RegExp(
  `^(?:那|${POLITE})*(?:${AGREE}|${DO}|${LIKE_THIS})(?:${AGREE}|${DO}|${LIKE_THIS}|${POLITE})*$`,
  "u",
);

const ENGLISH_WORDS = [
  "ok",
  "okay",
  "yes",
  "yeah",
  "yep",
  "sure",
  "fine",
  "great",
  "good",
  "perfect",
  "agreed",
  "approved",
  "confirm",
  "confirmed",
  "start",
  "go",
  "go ahead",
  "proceed",
  "continue",
  "do it",
  "please",
  "please do",
  "looks good",
  "looks good to me",
  "sounds good",
  "that's fine",
  "let's go",
  "lgtm",
];
const ENGLISH = new RegExp(
  `^(?:(?:${ENGLISH_WORDS.join("|")})(?: |$))+(?:(?:thanks|thank you)(?: |$))*$`,
  "u",
);

const REST = "(?:剩下的?|后面的?|没做完的?)";
const CARRY_ON = `(?:[你您请就再那把给我]*(?:继续|接着)(?:往下)?(?:[改做写弄办来退干]|处理|执行)?(?:下去|完)?${REST}?|[你您请就再那]*(?:继续|接着)?把?${REST}(?:也|都|全)?[改做写弄办]完|再?重?试(?:一[次下]|试)?)[吧啊呀啦]?`;
const RESUME = new RegExp(
  `^(?:那|好了|${POLITE}|${AGREE})*(?:${CARRY_ON})(?:${POLITE}|${AGREE})*$`,
  "u",
);
const RESUME_ENGLISH =
  /^(?:(?:ok|okay|yes|sure|please)(?: |$))*(?:continue|resume|go on|keep going|carry on|try again|retry|finish the rest|continue with the rest)(?: (?:please|thanks|thank you))*$/u;

/**
 * 整句话只是在说“同意”，没有别的要求，例如“好的，就这么改吧”。计划卡片等着时，界面据此当作点了“开始”，或请用户去
 * 点；服务据此不作废卡片。听着像在问的（“没问题吧”“对吧”）不算。它不是同意记录：要不要做仍只看 decide。
 */
export function isApprovalText(text: string): boolean {
  const clauses = clausesOf(text);
  return CHINESE.test(clauses.join("")) || ENGLISH.test(clauses.join(" "));
}

/** 整句话只是叫停住的任务“接着做”，等于点了那个按钮。带着新要求的（“接着把金额也改了”）、在问的都不算。 */
export function isResumeText(text: string): boolean {
  const clauses = clausesOf(text);
  return RESUME.test(clauses.join("")) || RESUME_ENGLISH.test(clauses.join(" "));
}

const clausesOf = (text: string): string[] =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll("’", "'")
    .split(/[\s,。.!~、;:…]+/u)
    .filter(Boolean);
