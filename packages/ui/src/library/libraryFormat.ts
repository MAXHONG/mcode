import type { LibraryDocument, LibraryRemoteInfo } from "@mcode/shared";
import type { PanelTone } from "@/panel-kit/index.js";

const NO_ACCESS = "library.status.noAccess";
/** 不是这一篇的权限问题时，状态和下一步都不同。 */
const REFUSED_STATUS: Readonly<Record<string, string | undefined>> = {
  "source-restricted": "library.status.restricted",
  "source-not-authorized": "library.status.notAuthorized",
};

/**
 * 文档需要告诉用户的状态；整理完成且原文没变时返回 null，不占位置。
 * 原文没有了最先说：此时整理和核对都做不了。没有权限的文档只有再试时才会排队，排队时说进度。
 * 停止同步和只登记标题是长期状态，排在正在进行和出了问题的整理状态后面。
 */
export function libraryDocumentState(
  document: Pick<LibraryDocument, "status" | "sourceState"> & {
    issue?: LibraryDocument["issue"];
  },
): { messageId: string; tone: PanelTone } | null {
  const { status, sourceState } = document;
  if (sourceState === "missing") return { messageId: "library.status.missing", tone: "warning" };
  if (sourceState === "no-access" && status !== "queued" && status !== "reading")
    return { messageId: REFUSED_STATUS[document.issue?.code ?? ""] ?? NO_ACCESS, tone: "warning" };
  switch (status) {
    case "queued":
      return { messageId: "library.status.queued", tone: "neutral" };
    case "reading":
      return { messageId: "library.status.reading", tone: "progress" };
    case "failed":
      return { messageId: "library.status.failed", tone: "danger" };
    case "partial":
      return { messageId: "library.status.partial", tone: "warning" };
  }
  if (sourceState === "detached") return { messageId: "library.status.detached", tone: "neutral" };
  if (status === "listed") return { messageId: "library.status.listed", tone: "neutral" };
  return sourceState === "changed"
    ? { messageId: "library.status.changed", tone: "warning" }
    : null;
}

type OnlineDocument = Pick<LibraryDocument, "remote" | "sourceState" | "issue">;

/** 在线文档已经删除、不让读或类型不支持，打开原文只会失败。本机文件可能已经放回原处，不在此列。 */
export function isLibraryOriginalUnreadable(document: OnlineDocument): boolean {
  if (document.remote === null) return false;
  return (
    document.sourceState === "missing" ||
    document.sourceState === "no-access" ||
    document.issue?.code === "source-unsupported"
  );
}

/** 停止同步、已经删除或类型不支持的在线文档不能整理。没有权限的可以再试，可能已经开通。 */
export function canOrganizeLibraryDocument(document: OnlineDocument): boolean {
  if (document.remote === null) return true;
  return (
    document.sourceState !== "missing" &&
    document.sourceState !== "detached" &&
    document.issue?.code !== "source-unsupported"
  );
}

/** 所在的知识库和文件夹，例如“运营部知识库 / 周报 / 2026年”。 */
export function libraryLocationLabel(location: LibraryRemoteInfo["locations"][number]): string {
  return [location.scopeName, location.path].filter(Boolean).join(" / ");
}

export function formatLibraryDay(timestamp: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(timestamp);
}

/** 在线文档一天内可能改几次，写到分钟。 */
export function formatLibraryMinute(timestamp: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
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
