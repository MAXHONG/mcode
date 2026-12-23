export type PlainTextPart = { kind: "text"; text: string } | { kind: "link"; url: string };

/** 中文里网址后面常常直接跟标点或文字，遇到全角标点就算结束。 */
const HTTPS_URL = /https:\/\/[^\s<>"'`\\^{}|，。；：、！？（）【】《》「」“”‘’…]+/gu;
const TRAILING = /[.,;:!?)\]]+$/u;

/** 消息是不可信内容：只认 https 网址，显示的就是要打开的地址，不解析 HTML 和 Markdown。 */
export function splitPlainText(text: string): PlainTextPart[] {
  const parts: PlainTextPart[] = [];
  let end = 0;
  for (const match of text.matchAll(HTTPS_URL)) {
    const url = match[0].replace(TRAILING, "");
    if (!isHttpsUrl(url)) continue;
    if (match.index > end) parts.push({ kind: "text", text: text.slice(end, match.index) });
    parts.push({ kind: "link", url });
    end = match.index + url.length;
  }
  if (end < text.length) parts.push({ kind: "text", text: text.slice(end) });
  return parts;
}

export function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    // 带用户名的地址会让人看错要去的网站。
    return url.protocol === "https:" && url.hostname !== "" && !url.username && !url.password;
  } catch {
    return false;
  }
}
