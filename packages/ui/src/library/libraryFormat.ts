import type { LibraryDocument } from "@mcode/shared";

export type LibraryTone = "neutral" | "progress" | "warning" | "danger";

/**
 * 文档需要告诉用户的状态；整理完成且原文没变时返回 null，不占位置。
 * 原文丢失优先显示：此时重新整理和核对原文都做不了。
 */
export function libraryDocumentState(
  document: Pick<LibraryDocument, "status" | "sourceState">,
): { messageId: string; tone: LibraryTone } | null {
  if (document.sourceState === "missing")
    return { messageId: "library.status.missing", tone: "warning" };
  switch (document.status) {
    case "queued":
      return { messageId: "library.status.queued", tone: "neutral" };
    case "reading":
      return { messageId: "library.status.reading", tone: "progress" };
    case "failed":
      return { messageId: "library.status.failed", tone: "danger" };
    case "partial":
      return { messageId: "library.status.partial", tone: "warning" };
    case "ready":
      return document.sourceState === "changed"
        ? { messageId: "library.status.changed", tone: "warning" }
        : null;
  }
}

export function formatLibraryDay(timestamp: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(timestamp);
}

export interface HighlightPart {
  text: string;
  hit: boolean;
}

/** 与服务端搜索一致：全半角、大小写和空白不影响匹配，引号内的内容当作一个词。 */
const normalizeChar = (char: string) => char.normalize("NFKC").toLowerCase().replace(/\s+/gu, "");

export function splitLibraryQuery(query: string): string[] {
  const parts = query.match(/"[^"]+"|“[^”]+”|[^\s,，、;；]+/gu) ?? [];
  return parts
    .map((part) => [...part.replace(/^["“]|["”]$/gu, "")].map(normalizeChar).join(""))
    .filter((term) => term.length > 0);
}

/** 标出命中的文字。归一化后长度会变，因此逐字记录它在原文里的位置。 */
export function highlightLibraryText(text: string, terms: readonly string[]): HighlightPart[] {
  const chars = [...text];
  let normalized = "";
  const origin: number[] = [];
  chars.forEach((char, index) => {
    const value = normalizeChar(char);
    normalized += value;
    for (let count = 0; count < value.length; count++) origin.push(index);
  });
  const hits = new Set<number>();
  for (const term of terms) {
    for (let at = normalized.indexOf(term); at >= 0; at = normalized.indexOf(term, at + 1)) {
      for (let index = origin[at]!; index <= origin[at + term.length - 1]!; index++)
        hits.add(index);
    }
  }
  const parts: HighlightPart[] = [];
  chars.forEach((char, index) => {
    const hit = hits.has(index);
    const last = parts.at(-1);
    if (last?.hit === hit) last.text += char;
    else parts.push({ text: char, hit });
  });
  return parts;
}

/** 用户填写的来源链接只接受网页地址；空值表示清除。 */
export function isLibrarySourceUrl(value: string): boolean {
  try {
    return ["http:", "https:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}
