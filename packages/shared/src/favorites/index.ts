import type {
  ConversationExportTurn,
  ExportFormat,
  FavoriteEntry,
  FavoriteSourceRef,
} from "./contract.js";

export type {
  ConversationExportTurn,
  CreateFavoriteInput,
  ExportFormat,
  FavoriteEntry,
  FavoriteSourceRef,
  FavoritesStorageInfo,
  FavoriteTagStat,
  ListFavoritesInput,
  ListFavoritesResult,
  UpdateFavoriteInput,
} from "./contract.js";

const MAX_TAG_LENGTH = 40;
const MAX_TAGS_PER_ENTRY = 20;

export function normalizeFavoriteTags(raw?: readonly string[]): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const cleaned = item.trim().replace(/^#+/u, "").replace(/\s+/gu, " ").slice(0, MAX_TAG_LENGTH);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= MAX_TAGS_PER_ENTRY) break;
  }
  return out;
}

export function suggestFavoriteTitle(content: string, fallbackTitle?: string): string {
  const lines = content
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("```"));
  for (const line of lines) {
    const cleaned = line
      .replace(/^#{1,6}\s+/u, "")
      .replace(/^[-*+]\s+/u, "")
      .replace(/^\d+\.\s+/u, "")
      .replace(/[*_`~]/gu, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/gu, "$1")
      .trim();
    if (cleaned.length >= 2) {
      return cleaned.length > 60 ? `${cleaned.slice(0, 60)}…` : cleaned;
    }
  }
  const fb = fallbackTitle?.trim();
  if (fb) return fb.length > 60 ? `${fb.slice(0, 60)}…` : fb;
  return "未命名收藏";
}

export function buildSafeExportFileName(title: string, format: ExportFormat): string {
  const ext = format === "txt" ? "txt" : "md";
  const withoutControlChars = Array.from(title.trim())
    .map((ch) => (ch.charCodeAt(0) < 0x20 ? "_" : ch))
    .join("");
  const base = withoutControlChars
    .replace(/[<>:"/\\|?*]/gu, "_")
    .replace(/\s+/gu, "-")
    .replace(/-+/gu, "-")
    .replace(/^[-_.]+|[-_.]+$/gu, "")
    .slice(0, 80);
  return `${base || "mcode-export"}.${ext}`;
}

/**
 * 将 Markdown 转为易读纯文本：保留代码块内容、标题分层与列表缩进，去除格式符号杂音。
 */
export function markdownToPlainText(markdown: string): string {
  const lines = markdown.replace(/\r\n/gu, "\n").split("\n");
  const out: string[] = [];
  let inCodeBlock = false;

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (trimmed.startsWith("```")) {
      inCodeBlock = !inCodeBlock;
      if (!inCodeBlock) out.push("");
      continue;
    }
    if (inCodeBlock) {
      out.push(raw);
      continue;
    }
    if (/^[-*_]{3,}$/u.test(trimmed)) {
      out.push("----------------------------------------");
      continue;
    }
    let line = raw
      .replace(/^(\s*)#{1,6}\s+/u, "$1")
      .replace(/^(\s*)>\s?/u, "$1")
      .replace(/!\[([^\]]*)\]\([^)]+\)/gu, (_m, alt: string) => (alt ? `[图片: ${alt}]` : "[图片]"))
      .replace(/\[([^\]]+)\]\(([^)]+)\)/gu, "$1 ($2)")
      .replace(/`([^`]+)`/gu, "$1")
      .replace(/\*\*([^*]+)\*\*/gu, "$1")
      .replace(/__([^_]+)__/gu, "$1")
      .replace(/\*([^*]+)\*/gu, "$1")
      .replace(/~~([^~]+)~~/gu, "$1");
    // 简化 Markdown 表格分隔行
    if (/^\s*\|?[\s:-]+\|[\s|:-]*$/u.test(line)) {
      continue;
    }
    if (/^\s*\|.*\|\s*$/u.test(line)) {
      line = line
        .trim()
        .replace(/^\||\|$/gu, "")
        .split("|")
        .map((cell) => cell.trim())
        .join("  |  ");
    }
    out.push(line);
  }

  return out.join("\n").replace(/\n{3,}/gu, "\n\n").trim();
}

function formatIsoTime(ts?: number): string {
  const date = typeof ts === "number" && Number.isFinite(ts) ? new Date(ts) : new Date();
  return date.toISOString();
}

export function formatSingleAnswerExport(input: {
  title?: string;
  content: string;
  format: ExportFormat;
  source?: FavoriteSourceRef;
  tags?: string[];
  note?: string;
  createdAt?: number;
}): { filename: string; text: string } {
  const title = input.title?.trim() || suggestFavoriteTitle(input.content, input.source?.sessionTitle);
  const filename = buildSafeExportFileName(title, input.format);
  const tags = normalizeFavoriteTags(input.tags);
  const timestamp = formatIsoTime(input.createdAt);

  if (input.format === "txt") {
    const headerLines = [title, `导出时间: ${timestamp}`];
    if (input.source?.projectName) headerLines.push(`来源项目: ${input.source.projectName}`);
    if (input.source?.sessionTitle) headerLines.push(`来源会话: ${input.source.sessionTitle}`);
    if (tags.length > 0) headerLines.push(`标签: ${tags.map((t) => `#${t}`).join(" ")}`);
    if (input.note?.trim()) headerLines.push(`备注: ${input.note.trim()}`);
    headerLines.push("========================================", "");
    return {
      filename,
      text: `${headerLines.join("\n")}${markdownToPlainText(input.content)}\n`,
    };
  }

  const metaLines: string[] = [`# ${title}`, ""];
  const details: string[] = [];
  if (input.source?.projectName) details.push(`- **来源项目**：${input.source.projectName}`);
  if (input.source?.sessionTitle) details.push(`- **来源会话**：${input.source.sessionTitle}`);
  if (input.source?.model) details.push(`- **模型**：${input.source.model}`);
  if (tags.length > 0) details.push(`- **标签**：${tags.map((t) => `\`#${t}\``).join(" ")}`);
  details.push(`- **导出时间**：${timestamp}`);
  if (input.note?.trim()) details.push(`- **备注**：${input.note.trim()}`);
  if (details.length > 0) {
    metaLines.push(...details, "", "---", "");
  }
  return {
    filename,
    text: `${metaLines.join("\n")}${input.content.trim()}\n`,
  };
}

export function formatConversationExport(input: {
  title?: string;
  projectName?: string;
  turns: readonly ConversationExportTurn[];
  format: ExportFormat;
  exportedAt?: number;
}): { filename: string; text: string } {
  const title = input.title?.trim() || "Mcode 对话记录";
  const filename = buildSafeExportFileName(title, input.format);
  const timestamp = formatIsoTime(input.exportedAt);
  const validTurns = input.turns.filter((turn) => turn.content.trim().length > 0);

  if (input.format === "txt") {
    const lines = [title, `导出时间: ${timestamp}`];
    if (input.projectName) lines.push(`项目: ${input.projectName}`);
    lines.push("========================================", "");
    for (const turn of validTurns) {
      const speaker = turn.role === "user" ? "[用户]" : "[助手]";
      lines.push(speaker, markdownToPlainText(turn.content), "", "----------------------------------------", "");
    }
    return { filename, text: `${lines.join("\n").trim()}\n` };
  }

  const lines = [`# ${title}`, ""];
  if (input.projectName) lines.push(`- **项目**：${input.projectName}`);
  lines.push(`- **导出时间**：${timestamp}`, "", "---", "");
  for (const turn of validTurns) {
    const heading = turn.role === "user" ? "## 用户" : "## 助手";
    lines.push(heading, "", turn.content.trim(), "", "---", "");
  }
  return { filename, text: `${lines.join("\n").trim()}\n` };
}

export function formatFavoritesBundleExport(input: {
  bundleTitle?: string;
  entries: readonly FavoriteEntry[];
  format: ExportFormat;
}): { filename: string; text: string } {
  const bundleTitle = input.bundleTitle?.trim() || "Mcode 收藏夹导出";
  const filename = buildSafeExportFileName(bundleTitle, input.format);
  const timestamp = formatIsoTime();
  if (input.format === "txt") {
    const lines = [
      bundleTitle,
      `条目数: ${input.entries.length} | 导出时间: ${timestamp}`,
      "========================================",
      "",
    ];
    for (const [idx, entry] of input.entries.entries()) {
      lines.push(`${idx + 1}. ${entry.title}`);
      if (entry.tags.length > 0) lines.push(`标签: ${entry.tags.map((t) => `#${t}`).join(" ")}`);
      if (entry.source?.projectName) lines.push(`来源项目: ${entry.source.projectName}`);
      if (entry.note?.trim()) lines.push(`备注: ${entry.note.trim()}`);
      lines.push("", markdownToPlainText(entry.content), "", "----------------------------------------", "");
    }
    return { filename, text: `${lines.join("\n").trim()}\n` };
  }

  const lines = [
    `# ${bundleTitle}`,
    "",
    `- **条目数**：${input.entries.length}`,
    `- **导出时间**：${timestamp}`,
    "",
    "---",
    "",
  ];
  for (const [idx, entry] of input.entries.entries()) {
    lines.push(`## ${idx + 1}. ${entry.title}`, "");
    const meta: string[] = [];
    if (entry.tags.length > 0) meta.push(`标签：${entry.tags.map((t) => `\`#${t}\``).join(" ")}`);
    if (entry.source?.projectName) meta.push(`来源项目：${entry.source.projectName}`);
    if (entry.note?.trim()) meta.push(`备注：${entry.note.trim()}`);
    if (meta.length > 0) lines.push(`> ${meta.join(" · ")}`, "");
    lines.push(entry.content.trim(), "", "---", "");
  }
  return { filename, text: `${lines.join("\n").trim()}\n` };
}

// ───────────────────────── 标准 YAML Frontmatter (.md) 读写 ─────────────────────────

function yamlQuote(value: string): string {
  return JSON.stringify(value);
}

/**
 * 序列化为标准 YAML Frontmatter + Markdown 正文，兼容 Obsidian / VS Code / 任意 Markdown 编辑器。
 */
export function serializeFavoriteMarkdown(entry: FavoriteEntry): string {
  const fm: string[] = [
    "---",
    `id: ${yamlQuote(entry.id)}`,
    `title: ${yamlQuote(entry.title)}`,
    `tags: [${entry.tags.map((t) => yamlQuote(t)).join(", ")}]`,
    `pinned: ${entry.pinned ? "true" : "false"}`,
    `createdAt: ${yamlQuote(new Date(entry.createdAt).toISOString())}`,
    `updatedAt: ${yamlQuote(new Date(entry.updatedAt).toISOString())}`,
  ];
  if (entry.note?.trim()) fm.push(`note: ${yamlQuote(entry.note.trim())}`);
  if (entry.source?.projectName) fm.push(`projectName: ${yamlQuote(entry.source.projectName)}`);
  if (entry.source?.workspacePath) fm.push(`workspacePath: ${yamlQuote(entry.source.workspacePath)}`);
  if (entry.source?.sessionId) fm.push(`sessionId: ${yamlQuote(entry.source.sessionId)}`);
  if (entry.source?.sessionTitle) fm.push(`sessionTitle: ${yamlQuote(entry.source.sessionTitle)}`);
  if (entry.source?.messageId) fm.push(`messageId: ${yamlQuote(entry.source.messageId)}`);
  if (entry.source?.model) fm.push(`model: ${yamlQuote(entry.source.model)}`);
  fm.push("---", "");
  return `${fm.join("\n")}${entry.content.trimEnd()}\n`;
}

function parseYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed;
    } catch {
      // fall through
    }
  }
  if (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2) {
    return trimmed.slice(1, -1).replace(/''/gu, "'");
  }
  return trimmed;
}

function parseYamlStringArray(raw: string): string[] {
  const trimmed = raw.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return normalizeFavoriteTags(parsed.filter((item): item is string => typeof item === "string"));
      }
    } catch {
      const inner = trimmed.slice(1, -1).trim();
      if (!inner) return [];
      return normalizeFavoriteTags(inner.split(",").map((part) => parseYamlScalar(part)));
    }
  }
  return [];
}

function parseTimestamp(raw: string | undefined, fallbackMs: number): number {
  if (!raw) return fallbackMs;
  const num = Number(raw);
  if (Number.isFinite(num) && num > 1_000_000_000_000) return Math.trunc(num);
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : fallbackMs;
}

/**
 * 解析带 YAML Frontmatter 的本地 .md 文件；对于用户在目录中手动新建的普通 .md 文件也能兼容读取。
 */
export function parseFavoriteMarkdown(
  raw: string,
  fallback: { id: string; filePath?: string; mtimeMs?: number },
): FavoriteEntry {
  const normalized = raw.replace(/\r\n/gu, "\n");
  const nowFallback = fallback.mtimeMs ?? Date.now();
  const meta: Record<string, string> = {};
  const listTags: string[] = [];
  let body = normalized;

  if (normalized.startsWith("---\n")) {
    const endIdx = normalized.indexOf("\n---\n", 4);
    const endIdxEof = endIdx === -1 && normalized.endsWith("\n---") ? normalized.length - 4 : -1;
    const closeAt = endIdx !== -1 ? endIdx : endIdxEof;
    if (closeAt !== -1) {
      const fmBlock = normalized.slice(4, closeAt);
      body = endIdx !== -1 ? normalized.slice(endIdx + 5) : "";
      let readingTagsList = false;
      for (const line of fmBlock.split("\n")) {
        const listItem = line.match(/^\s*-\s+(.+)$/u);
        if (readingTagsList && listItem) {
          listTags.push(parseYamlScalar(listItem[1] ?? ""));
          continue;
        }
        readingTagsList = false;
        const kv = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/u);
        if (!kv) continue;
        const key = kv[1] ?? "";
        const val = kv[2] ?? "";
        if (key === "tags" && val.trim() === "") {
          readingTagsList = true;
        } else {
          meta[key] = val;
        }
      }
    }
  }

  const content = body.replace(/^\n+/u, "").trimEnd();
  const id = (meta.id ? parseYamlScalar(meta.id) : "") || fallback.id;
  const title =
    (meta.title ? parseYamlScalar(meta.title) : "") || suggestFavoriteTitle(content, fallback.id);
  const tags =
    listTags.length > 0
      ? normalizeFavoriteTags(listTags)
      : meta.tags
        ? parseYamlStringArray(meta.tags)
        : [];
  const pinned = meta.pinned ? parseYamlScalar(meta.pinned).toLowerCase() === "true" : false;
  const note = meta.note ? parseYamlScalar(meta.note) : undefined;
  const createdAt = parseTimestamp(meta.createdAt ? parseYamlScalar(meta.createdAt) : undefined, nowFallback);
  const updatedAt = parseTimestamp(meta.updatedAt ? parseYamlScalar(meta.updatedAt) : undefined, createdAt);

  const source: FavoriteSourceRef = {};
  if (meta.projectName) source.projectName = parseYamlScalar(meta.projectName);
  if (meta.workspacePath) source.workspacePath = parseYamlScalar(meta.workspacePath);
  if (meta.sessionId) source.sessionId = parseYamlScalar(meta.sessionId);
  if (meta.sessionTitle) source.sessionTitle = parseYamlScalar(meta.sessionTitle);
  if (meta.messageId) source.messageId = parseYamlScalar(meta.messageId);
  if (meta.model) source.model = parseYamlScalar(meta.model);

  return {
    id,
    title,
    content,
    tags,
    ...(note ? { note } : {}),
    pinned,
    ...(Object.keys(source).length > 0 ? { source } : {}),
    createdAt,
    updatedAt,
    ...(fallback.filePath ? { filePath: fallback.filePath } : {}),
  };
}
