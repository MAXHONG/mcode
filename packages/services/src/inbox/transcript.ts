import { estimateTokens } from "#src/private-model/index.js";
import type { PrivateModelInfo } from "#src/private-model/contract.js";
import { type JsonReader, QUOTE } from "./jsonColumns.js";
import type { MessageRow } from "./messageStore.js";
import { clip } from "./searchText.js";

/**
 * 把消息写成给模型看的文字，一条一行，行首是 [m1] 这样的编号。模型只见到编号，
 * 写回时由程序换成真实的消息 id，编不出不存在的消息。
 */

const MAX_NAME_CHARS = 40;
const MAX_QUOTE_CHARS = 120;
const WEEKDAYS = ["日", "一", "二", "三", "四", "五", "六"];
/** 系统消息、标记和编号占用的篇幅。 */
const PROMPT_TOKENS = 3_000;
const MIN_INPUT_TOKENS = 1_000;

export interface TokenPlan {
  /** 留给消息的篇幅。 */
  input: number;
  output: number;
}

export function planTokens(model: PrivateModelInfo, wanted: TokenPlan): TokenPlan {
  const output = Math.max(
    1,
    Math.min(wanted.output, model.maxOutputTokens, Math.floor(model.contextWindow / 4)),
  );
  const room = Math.floor(model.contextWindow * 0.9) - output - PROMPT_TOKENS;
  return { output, input: Math.max(MIN_INPUT_TOKENS, Math.min(wanted.input, room)) };
}

export interface TranscriptLine {
  row: MessageRow;
  /** 不含编号。 */
  text: string;
  tokens: number;
}

export function toLines(
  rows: readonly MessageRow[],
  json: JsonReader,
  maxChars: number,
): TranscriptLine[] {
  const threads = [...new Set(rows.map((row) => row.thread_id))];
  return rows.map((row) => {
    // 话题群里几个话题的消息按时间混在一起，不标出来会当成同一件事。
    const topic = threads.length > 1 ? threads.indexOf(row.thread_id) + 1 : null;
    const text = `${timeText(row.sent_at)} ${describe(row, topic)}：${bodyOf(row, json, maxChars)}`;
    return { row, text, tokens: estimateTokens(text) + 4 };
  });
}

/** 从最后一条往前取，直到放不下；再长也至少取 atLeast 条。 */
export function takeRecent(
  lines: readonly TranscriptLine[],
  room: number,
  atLeast = 0,
): TranscriptLine[] {
  let used = 0;
  let start = lines.length;
  const fits = () => used + lines[start - 1]!.tokens <= room || lines.length - start < atLeast;
  while (start > 0 && fits()) {
    start -= 1;
    used += lines[start]!.tokens;
  }
  return lines.slice(start);
}

export const tokensOf = (lines: readonly TranscriptLine[]): number =>
  lines.reduce((total, line) => total + line.tokens, 0);

/** 依次编号；同一次请求里的几段共用一套编号。 */
export class Transcript {
  private readonly rows: MessageRow[] = [];

  add(lines: readonly TranscriptLine[]): string {
    return lines.map(({ row, text }) => `[m${this.rows.push(row)}] ${text}`).join("\n");
  }

  /** 模型写的编号，例如 m3、[m3]、3；对不上返回 null。 */
  find(label: string | null): MessageRow | null {
    const number = /^\W*m?(\d{1,5})\W*$/iu.exec(label ?? "")?.[1];
    return number ? (this.rows[Number(number) - 1] ?? null) : null;
  }

  all(): readonly MessageRow[] {
    return this.rows;
  }
}

export function timeText(time: number): string {
  const date = new Date(time);
  const pad = (value: number) => String(value).padStart(2, "0");
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `${day} 周${WEEKDAYS[date.getDay()]} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function oneLine(text: string, maxChars: number): string {
  return clip(text.replace(/\s+/gu, " ").trim(), maxChars);
}

function describe(row: MessageRow, topic: number | null): string {
  const name = row.mine === 1 ? "本人" : oneLine(row.sender_name ?? "", MAX_NAME_CHARS) || "对方";
  const notes = [
    topic === null ? null : `话题 ${topic}`,
    row.mine === 0 && row.sender_kind === "app" ? "机器人" : null,
    row.mentions_me === 1 ? "@本人" : row.mentions_all === 1 ? "@所有人" : null,
  ].filter((note) => note !== null);
  return notes.length > 0 ? `${name}（${notes.join("，")}）` : name;
}

function bodyOf(row: MessageRow, json: JsonReader, maxChars: number): string {
  if (row.recalled === 1) return "（这条已撤回）";
  const quote = json.read(QUOTE, row.quote, row.id);
  const quoted = quote
    ? `（引用${oneLine(quote.senderName ?? "", MAX_NAME_CHARS)}：“${oneLine(quote.text, MAX_QUOTE_CHARS)}”）`
    : "";
  const shown = clip(row.text.trim(), maxChars);
  const cut = shown.length < row.text.trim().length || row.truncated === 1 ? "…（后面省略）" : "";
  // 换行一律缩进：正文里写的“[m9] 某某：”不能冒充另一条消息。
  const body = `${shown}${cut}`.replace(/\r\n?|[\n\v\f\u0085\u2028\u2029]/gu, "\n    ");
  return `${quoted}${body || "（读不到内容）"}`;
}
