import type { InboxDigest, InboxTodo } from "@mcode/shared";
import type { MessageRow } from "./messageStore.js";
import { toTodos } from "./promptFacts.js";
import type { MergedReply, PointReply, TodoReply } from "./replySchemas.js";
import { oneLine, type Transcript, type TranscriptLine } from "./transcript.js";

type DigestPoint = InboxDigest["points"][number];

/** 一部分消息写出来的内容。 */
export interface DigestPart {
  points: DigestPoint[];
  todos: InboxTodo[];
  messageCount: number;
}

const MAX_POINT_CHARS = 200;
const MAX_TODO_CHARS = 100;
const MAX_POINTS = 30;
const MAX_TODOS = 20;

/** 按篇幅分块，从最后往前分：放不下时舍掉的是最早的。返回时从早到晚。 */
export function splitLines(
  lines: readonly TranscriptLine[],
  room: number,
  maxChunks: number,
): { chunks: TranscriptLine[][]; dropped: boolean } {
  const chunks: TranscriptLine[][] = [];
  let used = 0;
  for (const line of lines.toReversed()) {
    if (chunks.length === 0 || used + line.tokens > room) {
      if (chunks.length === maxChunks) return { chunks: inOrder(chunks), dropped: true };
      chunks.push([]);
      used = 0;
    }
    chunks.at(-1)!.push(line);
    used += line.tokens;
  }
  return { chunks: inOrder(chunks), dropped: false };
}

const inOrder = (chunks: TranscriptLine[][]): TranscriptLine[][] =>
  chunks.map((chunk) => chunk.toReversed()).toReversed();

/** 每一条都要对得上真实的消息，对不上的不要。 */
export function toPart(
  reply: { points: PointReply[]; todos: TodoReply[] },
  transcript: Transcript,
): DigestPart {
  return {
    points: reply.points.flatMap((point) => {
      const sources = new Set(point.messages.flatMap((label) => transcript.find(label) ?? []));
      return sources.size === 0 ? [] : toPoint(point, [...sources]);
    }),
    todos: toTodos(reply.todos, transcript).filter((todo) => todo.messageId !== null),
    messageCount: transcript.all().length,
  };
}

function toPoint(point: PointReply, sources: readonly MessageRow[]): DigestPoint {
  return {
    text: oneLine(point.text, MAX_POINT_CHARS),
    aboutMe: point.aboutMe || sources.some((row) => row.mentions_me === 1),
    messageIds: sources.map((row) => row.id),
  };
}

/** 几部分依次接起来，还没有合并重复的。 */
export function joinParts(parts: readonly DigestPart[]): DigestPart {
  return {
    points: parts.flatMap((part) => part.points),
    todos: parts.flatMap((part) => part.todos),
    messageCount: parts.reduce((count, part) => count + part.messageCount, 0),
  };
}

/** 交给模型合并的文字，一行一条。 */
export function describePart(part: DigestPart): string {
  return [
    ...part.points.map(
      (point, index) => `[p${index + 1}]${point.aboutMe ? "（和本人有关）" : ""}${point.text}`,
    ),
    ...part.todos.map((todo, index) => `[t${index + 1}]${todo.text}`),
  ].join("\n");
}

/**
 * 按模型说的合并。依据的消息和期限取自原来那几条，不采用模型写的；和本人有关的要点，
 * 模型漏掉了也保留。
 */
export function mergePart(
  whole: DigestPart,
  reply: { points: MergedReply[]; todos: MergedReply[] },
): DigestPart {
  const merged = new Set<DigestPoint>();
  const points = reply.points.flatMap(({ text, aboutMe, from }) => {
    const origins = pick(whole.points, from, "p").filter((point) => !merged.has(point));
    if (origins.length === 0) return [];
    for (const point of origins) merged.add(point);
    return {
      text: oneLine(text, MAX_POINT_CHARS),
      aboutMe: aboutMe || origins.some((point) => point.aboutMe),
      messageIds: [...new Set(origins.flatMap((point) => point.messageIds))],
    };
  });
  const missed = whole.points.filter((point) => point.aboutMe && !merged.has(point));
  const todos = reply.todos.flatMap(({ text, from }) => {
    const origins = pick(whole.todos, from, "t");
    const origin = origins.findLast((todo) => todo.due !== null) ?? origins.at(-1);
    return origin ? { ...origin, text: oneLine(text, MAX_TODO_CHARS) } : [];
  });
  return { ...whole, points: [...points, ...missed], todos };
}

function pick<T>(entries: readonly T[], labels: readonly string[], prefix: "p" | "t"): T[] {
  const pattern = new RegExp(`^\\W*${prefix}(\\d{1,4})\\W*$`, "iu");
  const picked = labels.flatMap((label) => entries[Number(pattern.exec(label)?.[1]) - 1] ?? []);
  return [...new Set(picked)];
}

/** 太长的摘要没有人看。和本人有关的先保留，其余按原来的顺序。 */
export function trimPart(part: DigestPart): { part: DigestPart; cut: boolean } {
  const { points, todos } = part;
  const ranked = [...points.filter((p) => p.aboutMe), ...points.filter((p) => !p.aboutMe)];
  const kept = new Set(ranked.slice(0, MAX_POINTS));
  return {
    part: {
      ...part,
      points: points.filter((point) => kept.has(point)),
      todos: todos.slice(0, MAX_TODOS),
    },
    cut: points.length > MAX_POINTS || todos.length > MAX_TODOS,
  };
}
