import { LibraryError, libraryErrorCode } from "@mcode/shared";
import { estimateTokens, quoteData } from "#src/private-model/index.js";
import type { OpenDocument, TextSnapshot } from "./documentBook.js";
import { blockKey, rowKey } from "./documentReading.js";
import type { GridSnapshot } from "./gridSnapshot.js";
import { aroundRows, countText, gapNotes, headLine, rowLines } from "./gridText.js";
import type { SourceLine } from "./librarySources.js";
import { inputLimit } from "./messageBudget.js";
import { askModel, withoutThinking } from "./modelLoop.js";
import { NOTES_PROMPT, notesTurn } from "./prompts.js";
import { type Given, WHOLE_PART } from "./readingRecord.js";
import { blockLine, nameLine, numberText } from "./readingTools.js";
import { clipText, oneLine, quoteNames } from "./resultText.js";
import type { WholeNotes } from "./taskMemory.js";
import type { TaskSession } from "./taskSession.js";
import { digestOf } from "./threadStore.js";
import type { Toolbox } from "./toolbox.js";
import type { ToolInput } from "./toolSchemas.js";

/** 一段最多这么长：再长，记要点时容易漏。 */
const MAX_PIECE_TOKENS = 30_000;
const MIN_PIECE_TOKENS = 1_000;
/** 再多就要问太多次模型，剩下的照实说没有读。 */
const MAX_PIECES = 24;
const MIN_NOTE_TOKENS = 300;
const MAX_NOTE_TOKENS = 3_000;
const MAX_SECTION_CHARS = 60;
/** 表头上面的字跟着每一段都给一遍，再长就只在最前面给一次全的。 */
const MAX_ABOVE_CHARS = 1_000;

/** 一段正文、一行表格，或本机文件的一行。 */
interface WholeLine {
  part: string;
  /** 这一部分的表名和表头；分段读时每一段都要带着。没有的为空文字。 */
  head: string;
  /** 看过这一行，就是看过了哪几处。 */
  keys: readonly string[];
  text: string;
  /** 段落编号或行号，AI 照着它回去看原文；本机文件没有。 */
  label: string | null;
  /** 在哪个标题下面，或哪一张表。 */
  section: string | null;
}

interface Position {
  line: number;
  /** 一行自己就放不下时，从第几个字接着读。 */
  offset: number;
}

interface Piece {
  start: Position;
  next: Position;
  text: string;
  first: WholeLine;
  last: WholeLine;
  given: Given[];
}

/**
 * 读完整份。放得下就把全文给模型；放不下时一段一段请它记要点，再把全部要点给它，所以开头不会因为后面太长而丢掉。
 * maxTokens 是全文或全部要点最多多长。
 */
export async function readWhole(
  session: TaskSession,
  toolbox: Toolbox,
  { document: label, sheet, question }: ToolInput<"read_whole">,
  maxTokens: number,
): Promise<string> {
  const document = await toolbox.reader.open(label);
  const { record } = session.memory;
  await session.noteReading(document.number);
  const pieceTokens = await pieceLimit(session);
  const { lines, isPartial, empty, unsupported, grids } = await linesOf(
    session,
    toolbox,
    document,
    sheet ?? null,
    pieceTokens * MAX_PIECES,
  );
  const unread = record.unreadIn(document.number);
  const notes = [
    ...(empty.length > 0 ? [`下面这几张表是空的：\n${quoteNames(empty)}`] : []),
    ...(unsupported.length > 0
      ? [
          `下面这几个页签里放的不是普通的表格，接口读不了，一点也没有读到，要告诉用户：\n${quoteNames(unsupported)}`,
        ]
      : []),
    ...gapNotes(grids),
    ...(isPartial ? ["后面还有没有取到的内容，不能当作全部，要告诉用户。"] : []),
    ...(unread > 0
      ? [
          `另有 ${unread} 处图片、附件这样的内容读不出来。和问题有关时告诉用户，不要猜里面写了什么。`,
        ]
      : []),
  ];
  const text = wholeText(lines);
  if (estimateTokens(text) <= maxTokens) {
    for (const given of givenOf(document.number, lines)) record.give(given);
    const body = quoteData(`${nameLine(document)}\n${text}`);
    return [`${numberText(document)}，全文都在这里：`, body, ...notes].join("\n");
  }
  return readInPieces(session, document, { lines, question, notes, maxTokens, pieceTokens });
}

async function pieceLimit(session: TaskSession): Promise<number> {
  const model = await session.parts.gateway.describe("assist");
  return Math.min(MAX_PIECE_TOKENS, Math.floor(inputLimit(model, []) * 0.6));
}

interface WholeContent {
  lines: WholeLine[];
  /** 平台上还有，没有取到。 */
  isPartial: boolean;
  /** 一个字也没有的表。 */
  empty: string[];
  /** 接口读不了的页签。 */
  unsupported: string[];
  grids: GridSnapshot[];
}

const noContent = (): WholeContent => ({
  lines: [],
  isPartial: false,
  empty: [],
  unsupported: [],
  grids: [],
});

async function linesOf(
  session: TaskSession,
  { library, reading }: Toolbox,
  document: OpenDocument,
  sheet: string | null,
  maxTokens: number,
): Promise<WholeContent> {
  if (!document.online) {
    const lines = await library.lines(document);
    return { ...noContent(), lines: lines.map(toSourceLine) };
  }
  if (document.kind === "text") {
    const snapshot = await reading.text(document);
    return { ...noContent(), lines: textLines(snapshot), isPartial: !snapshot.complete };
  }
  const content = noContent();
  const add = (snapshot: GridSnapshot) => {
    const lines = gridLines(document, snapshot);
    if (lines.length === 0) content.empty.push(snapshot.grid.name);
    if (!snapshot.complete) content.isPartial = true;
    content.grids.push(snapshot);
    for (const line of lines) content.lines.push(line);
    return estimateTokens(wholeText(lines));
  };
  if (sheet !== null) {
    add(await reading.grid(document, sheet));
    return content;
  }
  const { record } = session.memory;
  const grids = await reading.grids(document);
  let used = 0;
  for (const [index, grid] of grids.entries()) {
    if (grid.unsupported) {
      content.unsupported.push(grid.name);
      continue;
    }
    if (used > maxTokens) {
      // 前面的已经多到分段也读不完，后面的表不再去取。
      content.isPartial = true;
      record.cut(document.number, grid.id);
      continue;
    }
    // 几十张表要取好几分钟，中间不能一点动静都没有。
    if (grids.length > 1) {
      record.fetched(document.number, { done: index, total: grids.length });
      await session.saveReading();
    }
    used += add(await reading.load(document, grid));
  }
  if (grids.length > 1) {
    record.fetched(document.number, { done: grids.length, total: grids.length });
    await session.saveReading();
  }
  return content;
}

const toSourceLine = ({ section, text }: SourceLine): WholeLine => ({
  part: WHOLE_PART,
  head: "",
  keys: [text],
  text,
  label: null,
  section,
});

const textLines = ({ blocks }: TextSnapshot): WholeLine[] =>
  blocks.map((entry) => {
    const { block, label } = entry;
    const heading = "heading" in block.spot ? block.spot.heading : null;
    return {
      part: WHOLE_PART,
      head: "",
      keys: [blockKey(block)],
      text: blockLine(entry),
      label,
      section: block.kind === "heading" ? block.text : heading,
    };
  });

function gridLines(document: OpenDocument, snapshot: GridSnapshot): WholeLine[] {
  const { grid, rows, columns } = snapshot;
  const name = clipText(oneLine(grid.name), MAX_SECTION_CHARS);
  const own = { part: grid.id, label: null, section: name };
  const title = `表名：${name}，${countText(snapshot)}`;
  const around = aroundRows(snapshot);
  const above = around.map(({ text }) => text).join("\n");
  const apart = around.map(({ key, text }) => ({ ...own, head: title, keys: [key], text }));
  if (rows.length === 0) return apart;
  const isLong = above.length > MAX_ABOVE_CHARS;
  const head = [
    title,
    ...(above ? [clipText(above, MAX_ABOVE_CHARS)] : []),
    headLine(document, columns),
  ].join("\n");
  const texts = rowLines(rows, columns, Number.POSITIVE_INFINITY);
  const lines = rows.map(({ label, row }, index) => ({
    ...own,
    head,
    keys: [rowKey(row), ...(index === 0 && !isLong ? around.map(({ key }) => key) : [])],
    text: texts[index]!,
    label,
  }));
  return isLong ? [...apart, ...lines] : lines;
}

const givenOf = (document: number, lines: readonly WholeLine[]): Given[] =>
  [...Map.groupBy(lines, ({ part }) => part)].map(([part, own]) => ({
    document,
    part,
    keys: own.flatMap(({ keys }) => keys),
    counted: false,
  }));

const wholeText = (lines: readonly WholeLine[]) =>
  lines
    .flatMap(({ head, text }, index) =>
      head && head !== lines[index - 1]?.head ? [head, text] : [text],
    )
    .join("\n");

/** 一段一段地读。停下来以后接着读时，已经记过要点的几段不再问。 */
async function readInPieces(
  session: TaskSession,
  document: OpenDocument,
  input: {
    lines: readonly WholeLine[];
    question: string;
    notes: readonly string[];
    maxTokens: number;
    pieceTokens: number;
  },
): Promise<string> {
  const { memory } = session;
  const { record } = memory;
  const { number } = document;
  const { lines, notes, maxTokens } = input;
  const kept = memory.notes.get(number) ?? {
    question: input.question,
    pieceTokens: input.pieceTokens,
    pieces: new Map<string, string>(),
  };
  memory.notes.set(number, kept);
  const most = Math.max(1, Math.min(MAX_PIECES, Math.floor(maxTokens / MIN_NOTE_TOKENS)));
  let left = cutPieces(number, lines, kept.pieceTokens, { line: 0, offset: 0 });
  const found: string[] = [];
  while (left.length > 0 && found.length < most) {
    const total = Math.min(most, found.length + left.length);
    record.pieces(number, { done: found.length, total });
    await session.saveReading();
    const piece = left[0]!;
    const noteTokens = Math.min(
      MAX_NOTE_TOKENS,
      Math.max(MIN_NOTE_TOKENS, Math.floor((maxTokens * 0.9) / total)),
    );
    try {
      const text = await notesOf(session, document, kept, piece, noteTokens);
      found.push(`【第 ${found.length + 1} 段：${rangeText(piece)}】\n${text}`);
    } catch (error) {
      // 按字数估的可能偏小，厂商嫌长时把后面的切短再来。
      if (libraryErrorCode(error) !== "too-long" || kept.pieceTokens <= MIN_PIECE_TOKENS)
        throw error;
      kept.pieceTokens = Math.floor(kept.pieceTokens / 2);
      left = cutPieces(number, lines, kept.pieceTokens, piece.start);
      continue;
    }
    record.note(piece.given);
    left = left.slice(1);
  }
  const [unread] = left;
  const unreadParts = unread ? lines.slice(unread.start.line).map(({ part }) => part) : [];
  for (const part of new Set(unreadParts)) record.cut(number, part);
  record.pieces(number, null);
  await session.saveReading();
  record.giveNotes(number);
  memory.notes.delete(number);
  return [
    `${numberText(document)}，太长，分成 ${found.length} 段读的，下面是每一段的要点。回答要用上全部要点，并说出在哪一节、哪一张表；要核对原文，用 read_document 从对应的编号接着看。`,
    quoteData([nameLine(document), ...found].join("\n\n")),
    ...(unread
      ? [
          `${unread.first.label ? `从 ${unread.first.label} 开始` : "再后面"}的太长，没有读。回答时要告诉用户读到哪里，不要说成全部。`,
        ]
      : []),
    ...notes,
  ].join("\n");
}

async function notesOf(
  session: TaskSession,
  document: OpenDocument,
  kept: WholeNotes,
  piece: Piece,
  maxChars: number,
): Promise<string> {
  const digest = digestOf(piece.text);
  const known = kept.pieces.get(digest);
  if (known) return known;
  const where = piece.first.section ? `\n这一段从“${sectionText(piece.first)}”开始` : "";
  const response = await askModel(
    session,
    [
      { role: "system", content: NOTES_PROMPT },
      {
        role: "user",
        content: notesTurn({
          question: kept.question,
          text: `${nameLine(document)}${where}\n${piece.text}`,
          maxChars,
        }),
      },
    ],
    {},
  );
  const written = withoutThinking(response.text);
  if (!written) throw new LibraryError("model-failed");
  const text =
    written.length > maxChars
      ? `${clipText(written, maxChars)}\n（这一段的要点太多，后面的没有放进来，不能当作全部）`
      : written;
  kept.pieces.set(digest, text);
  return text;
}

const sectionText = ({ section }: WholeLine) => clipText(oneLine(section ?? ""), MAX_SECTION_CHARS);

/** 这一段从哪里到哪里，AI 靠它说出在哪一节，也靠它回去看原文。 */
function rangeText({ first, last }: Piece): string {
  const sections = [...new Set([first, last].map(sectionText).filter(Boolean))];
  const labels = [...new Set([first.label, last.label].filter((label) => label !== null))];
  return [
    ...(sections.length > 0 ? [sections.map((section) => `“${section}”`).join("到")] : []),
    ...(labels.length > 0 ? [labels.join(" 到 ")] : []),
  ].join("，");
}

function cutPieces(
  document: number,
  lines: readonly WholeLine[],
  maxTokens: number,
  start: Position,
): Piece[] {
  const pieces: Piece[] = [];
  let at = start;
  while (at.line < lines.length) {
    const piece = takePiece(document, lines, maxTokens, at);
    pieces.push(piece);
    at = piece.next;
  }
  return pieces;
}

function takePiece(
  document: number,
  lines: readonly WholeLine[],
  maxTokens: number,
  start: Position,
): Piece {
  const texts: string[] = [];
  let head = "";
  let used = 0;
  let { line: index, offset } = start;
  for (; index < lines.length; index += 1) {
    const line = lines[index]!;
    const rest = line.text.slice(offset);
    const before = [
      ...(line.head && line.head !== head ? [line.head] : []),
      ...(offset > 0 ? ["（接着上一段没有写完的那一行）"] : []),
    ];
    const cost = estimateTokens([...before, rest].join("\n")) + 1;
    if (used + cost > maxTokens) {
      if (texts.length > 0) break;
      const end = safeEnd(rest, Math.max(1, maxTokens - estimateTokens(before.join("\n"))));
      texts.push(...before, rest.slice(0, end));
      offset += end;
      break;
    }
    texts.push(...before, rest);
    used += cost;
    head = line.head;
    offset = 0;
  }
  const taken = lines.slice(start.line, index);
  return {
    start,
    next: { line: index, offset },
    text: texts.join("\n"),
    first: lines[start.line]!,
    last: taken.at(-1) ?? lines[start.line]!,
    given: givenOf(document, taken),
  };
}

/** 不把一个表情切成两半。 */
function safeEnd(text: string, end: number): number {
  const last = text.charCodeAt(end - 1);
  return end > 1 && last >= 0xd800 && last <= 0xdbff ? end - 1 : end;
}
