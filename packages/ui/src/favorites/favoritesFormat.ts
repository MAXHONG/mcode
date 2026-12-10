import type { FavoriteExportLabels } from "@mcode/shared";
import type { IntlInstance } from "@/i18n/IntlProvider.js";

/** 导出文件元信息标签：按当前界面语言生成，交给 shared 的纯格式化函数。 */
export function buildFavoriteExportLabels(intl: IntlInstance): FavoriteExportLabels {
  const t = (id: string) => intl.formatMessage({ id });
  return {
    exportedAt: t("favorites.exportLabel.exportedAt"),
    sourceProject: t("favorites.exportLabel.sourceProject"),
    sourceSession: t("favorites.exportLabel.sourceSession"),
    model: t("favorites.exportLabel.model"),
    tags: t("favorites.exportLabel.tags"),
    note: t("favorites.exportLabel.note"),
    project: t("favorites.exportLabel.project"),
    user: t("favorites.exportLabel.user"),
    assistant: t("favorites.exportLabel.assistant"),
    entryCount: t("favorites.exportLabel.entryCount"),
    image: t("favorites.exportLabel.image"),
    untitled: t("favorites.exportLabel.untitled"),
    conversationTitle: t("favorites.exportLabel.conversationTitle"),
    bundleTitle: t("favorites.exportLabel.bundleTitle"),
    markdownColon: t("favorites.exportLabel.markdownColon"),
  };
}

export function exportMimeType(format: "md" | "txt"): string {
  return format === "md" ? "text/markdown;charset=utf-8" : "text/plain;charset=utf-8";
}

export function formatFavoriteDateTime(ts: number, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(ts));
  } catch {
    return new Date(ts).toISOString().slice(0, 16).replace("T", " ");
  }
}

/** 列表摘要：优先备注，否则取正文去掉 Markdown 标记后的前 160 个字符。 */
export function buildFavoriteExcerpt(note: string | undefined, content: string): string {
  const trimmedNote = note?.trim();
  if (trimmedNote) return trimmedNote;
  return content
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/gu, " ")
    .replace(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replace(/[#>*_`~|-]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, 160);
}

/**
 * 手机远控 Host 白名单不含收藏频道：RPC 端在频道未注册超时后回 `name: "Unknown channel"`
 * （packages/rpc/src/channelServer.ts collectPendingRequest）。识别它以便把能力标记为不可用。
 */
export function isFavoritesChannelUnavailableError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const name = (error as { name?: unknown }).name;
  const message = (error as { message?: unknown }).message;
  return (
    name === "Unknown channel" ||
    (typeof message === "string" && message.includes("Channel name 'favorites'"))
  );
}

export function errorMessageOf(error: unknown): string | undefined {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  return undefined;
}
