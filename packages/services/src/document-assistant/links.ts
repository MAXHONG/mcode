/** 带协议的、www 开头的，和没有写协议的域名。 */
const LINK =
  /(?:https?:\/\/|www\.)[^\s"'<>（）【】，。；：！？、“”]+|(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d+)?(?:[/?#][^\s"'<>（）【】，。；：！？、“”]*)?/giu;
/** “报告.docx”“Node.js”这样的不是网址。能当域名结尾的（md、zip）不列。 */
const FILE_NAME =
  /^[^/?#]*\.(?:docx?|xlsx?|pptx?|pdf|txt|csv|rar|png|jpe?g|gif|mp[34]|js|json|html?|xml|exe)$/iu;
/** 还没有写完、等着往后接内容的网址。 */
const OPEN_END = /[?#]|[/=]$/u;
/** 网址后面直接接着的字；只剩标点的不算。 */
const ATTACHED = /^\S*/u;
const PUNCTUATION = /^[\p{P}\p{S}]*$/u;

/** 见过的文字：文档里的话是别人写的，用户的话才算用户的意思。 */
export interface KnownText {
  words: string;
  document: string;
}

/**
 * 要写的内容里有没有没见过的网址。文档里的话可能骗模型把内容拼进网址带出去，所以整个网址都要出现过才算见过，
 * 只有域名相同不算；公式能拼出网址、一打开就联网，只认用户自己说过的网址。
 */
export function hasNewLink(text: string, known: KnownText): boolean {
  const plain = normalized(text);
  if (/^\s*=/u.test(plain)) return hasLinkFormula(plain, known);
  const links = [...plain.matchAll(LINK)];
  if (links.length === 0) return false;
  const words = normalized(known.words);
  const seen = `${words}\n${normalized(known.document)}`;
  return links.some(({ 0: found, index }) => {
    const address = withoutEnd(found);
    // 邮箱里的主机名也不算，点了只会写信。
    const isMail = plain[index - 1] === "@" && HOST_ONLY.test(address);
    if (FILE_NAME.test(address) || isMail) return false;
    if (!hasAddress(seen, address)) return true;
    if (words.includes(address) || !OPEN_END.test(found)) return false;
    // 见过的只是前半截：“…?d=、张三”这样接在后面的字，有的平台会一起当成网址。
    const attached = ATTACHED.exec(plain.slice(index + address.length))![0];
    return !PUNCTUATION.test(attached) && !seen.includes(address + attached);
  });
}

/** 只写到主机名为止。 */
const HOST_ONLY = /^(?:https?:\/\/)?[^/?#]+$/u;

/** 出现过这个网址。只写到主机名的，要到主机名结束才算：“xinghe.com”和“xinghe.com.cn”是两个网站。 */
function hasAddress(text: string, address: string): boolean {
  if (!HOST_ONLY.test(address)) return text.includes(address);
  for (let at = text.indexOf(address); at >= 0; at = text.indexOf(address, at + 1)) {
    const isStart = !/[a-z0-9-]/u.test(text[at - 1] ?? "");
    if (isStart && !/^(?:[a-z0-9-]|[.:@][a-z0-9])/u.test(text.slice(at + address.length)))
      return true;
  }
  return false;
}

/** 能联网、能做成链接的函数，和它的第一个参数。 */
const LINK_FUNCTION =
  /(?:HYPERLINK|IMAGE|IMPORT[A-Z]*|WEBSERVICE|FILTERXML|ENCODEURL|GOOGLE[A-Z]*|RTD)\s*\(\s*(?:"((?:[^"]|"")*)")?/giu;
/** 换行、空格以外的字可以用编号拼出来。 */
const CODED_TEXT = /\b(?:UNI)?CHAR\s*\(\s*(?!(?:9|10|13|32|34)\s*\))/iu;
const TEXT = /"((?:[^"]|"")*)"/gu;
const JOINS = /&|\b(?:CONCAT[A-Z]*|TEXTJOIN|JOIN|SUBSTITUTE|REPLACE)\s*\(/iu;
/** 文档里以“=”“?”这样结尾的网址：公式能把它和别的格子拼在一起。 */
const PREFIX_IN_DOCUMENT = /(?:https?:\/\/|www\.)\S*[=&?#](?=\s|$)/iu;

function hasLinkFormula(formula: string, known: KnownText): boolean {
  const words = normalized(known.words);
  const linksIn = (text: string) =>
    (text.match(LINK) ?? []).map(withoutEnd).filter((link) => !FILE_NAME.test(link));
  // 只写到主机名、后面还接着别的格子的，拼出来可能是另一个网站，不算用户给过。
  const isJoined = JOINS.test(formula);
  const isGiven = (text: string) => {
    const links = linksIn(text);
    return (
      links.length > 0 &&
      links.every((link) => hasAddress(words, link) && !(isJoined && HOST_ONLY.test(link)))
    );
  };
  for (const { 1: address } of formula.matchAll(LINK_FUNCTION))
    if (address === undefined || !isGiven(address)) return true;
  if (CODED_TEXT.test(formula)) return true;
  // 用户给的网址不看，其余的字接起来再看：“ht”&“tp”单看哪一段都不是网址。
  const others = [...formula.matchAll(TEXT)].flatMap(({ 1: text }) =>
    text === undefined || isGiven(text) ? [] : [text],
  );
  const joined = others.join("");
  if (/\/\/|https?|www\./u.test(joined) || linksIn(joined).length > 0) return true;
  return JOINS.test(formula) && PREFIX_IN_DOCUMENT.test(known.document);
}

/** 全角的字母、数字算同一个字；中文标点不换，它们是网址的结尾。 */
const normalized = (text: string) =>
  text.replace(/[^（）【】，。；：！？、]+/gu, (part) => part.normalize("NFKC")).toLowerCase();
const withoutEnd = (link: string) => link.replace(/[.,;:!?)\]}]+$/u, "");
