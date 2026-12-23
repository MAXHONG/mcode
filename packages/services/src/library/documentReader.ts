import { LibraryError, type LibraryIssue, type LibraryIssueCode } from "@mcode/shared";
import type { ParsedDocument } from "#src/library-parse/contract.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { LibraryModelGateway } from "./catalog.js";
import {
  estimateTokens,
  halveChunk,
  planBudget,
  renderChunk,
  splitDocument,
  type DocumentChunk,
} from "./documentChunks.js";
import { chunkFailureCode, createAskModel, type ReadSession } from "./documentReaderRequest.js";
import {
  cardFrom,
  clip,
  createPointCollector,
  type ReadDocumentInput,
  type ReadDocumentResult,
} from "./documentReaderResult.js";
import { readTables } from "./documentReaderTables.js";
import { isSpreadsheet } from "./originalText.js";
import {
  cardMessages,
  cardReplySchema,
  chunkMessages,
  chunkReplySchema,
  wholeDocumentMessages,
  wholeReplySchema,
  type CardDraft,
  type PromptContext,
} from "./readerPrompts.js";

export type { ReadDocumentInput, ReadDocumentResult } from "./documentReaderResult.js";

export interface DocumentReader {
  /**
   * 整理一篇文档。没有指定模型、授权失败、限流和超时直接抛 LibraryError；取消时抛 signal.reason。
   * 个别块失败时保留其余结果，并在 issue 里写明失败的块数。
   */
  read(input: ReadDocumentInput): Promise<ReadDocumentResult>;
}

/** 12000 字拆三次后约 1500 字，仍然超长就不是长度的问题了。 */
const MAX_SPLIT_DEPTH = 3;
/** 连续这么多块都失败时停下：模型或网络多半有问题，继续只会浪费时间和额度。 */
const MAX_FAILED_STREAK = 3;
const OPENING_CHARS = 200;
const MAX_OUTLINE_CHARS = 3_000;
const MAX_DIGEST_CHARS = 300;

export function createDocumentReader(deps: {
  gateway: LibraryModelGateway;
  logger: ServiceLogger;
}): DocumentReader {
  return {
    async read(input) {
      input.signal.throwIfAborted();
      const startedAt = Date.now();
      const model = await deps.gateway.describe("read");
      const rules = fitRules(input.rules, model.contextWindow / 4);
      const context: PromptContext = {
        document: {
          fileName: input.fileName,
          online: input.online,
          title: input.parsed.title,
          sourceModifiedAt: input.sourceModifiedAt,
        },
        rules,
        knownDepartments: input.knownDepartments,
      };
      // 整篇一次读完的提示词最长，按它预留就不会低估。
      const promptTokens = wholeDocumentMessages(context, "").reduce(
        (sum, message) => sum + estimateTokens(message.content),
        OPENING_CHARS,
      );
      const budget = planBudget(model, promptTokens);
      const session: ReadSession = {
        input,
        context,
        budget,
        ask: createAskModel(deps.gateway, budget.outputTokens, input.signal),
        collector: createPointCollector(input.knownDepartments),
      };

      const result =
        isSpreadsheet(input.parsed) && input.parsed.tables.length > 0
          ? await readTables(session)
          : await readProse(session);
      deps.logger.info(undefined, "资料库文档整理完成", {
        documentId: input.documentId,
        points: result.points.length,
        dropped: session.collector.dropped,
        skippedRules: input.rules.length - rules.length,
        issue: result.issue?.code ?? null,
        durationMs: Date.now() - startedAt,
      });
      return result;
    },
  };
}

async function readProse(session: ReadSession): Promise<ReadDocumentResult> {
  const { input, collector } = session;
  const { chunks, truncated } = splitDocument(input.parsed, session.budget.chunkTokens);
  if (chunks.length === 0) throw new LibraryError("file-empty");

  let parts = chunks;
  let digests: string[] = [];
  let card: CardDraft | null = null;
  if (chunks.length === 1) {
    input.onProgress(0, 1);
    const whole = await readWhole(session, chunks[0]!);
    if (whole.halves) {
      parts = whole.halves;
    } else {
      parts = [];
      card = whole.card;
      digests = collector.points.map((point) => point.text);
    }
  }

  const total = parts.length + (card ? 0 : 1);
  const failure = await readParts(session, parts, digests, total);
  let cardIssue: LibraryIssue | null = null;
  if (!card) {
    input.onProgress(parts.length, total);
    try {
      card = await writeCard(session, digests);
    } catch (error) {
      // 要点已经读完，不因为最后一步写卡片失败而丢掉。
      const code = chunkFailureCode(error);
      if (!code) throw error;
      cardIssue = { code };
    }
  }
  input.onProgress(total || 1, total || 1);
  return {
    card: cardFrom(card, input, digests.join("\n")),
    points: collector.points,
    issue:
      failure ??
      (truncated ? { code: "content-truncated" } : null) ??
      // 丢掉的可能是真有的事项，标为没有整理完整，提问时会提示并直接去查原文。
      (collector.dropped > 0
        ? { code: "points-unmatched", detail: String(collector.dropped) }
        : null) ??
      cardIssue ??
      input.parsed.warnings[0] ??
      null,
  };
}

/** 整篇一次读完，省一次请求；太长时返回拆开的两半，由调用方按多块处理。 */
async function readWhole(
  session: ReadSession,
  chunk: DocumentChunk,
): Promise<{ card: CardDraft | null; halves: DocumentChunk[] | null }> {
  try {
    const reply = await session.ask(
      wholeDocumentMessages(session.context, renderChunk(chunk)),
      wholeReplySchema,
    );
    session.collector.add(chunk, reply.points);
    return { card: reply.card, halves: null };
  } catch (error) {
    const halves = chunkFailureCode(error) === "too-long" ? halveChunk(chunk) : null;
    if (!halves) throw error;
    return { card: null, halves };
  }
}

/** 逐块读要点，小结写进 digests。个别块失败时返回说明，全部失败时抛错。 */
async function readParts(
  session: ReadSession,
  parts: readonly DocumentChunk[],
  digests: string[],
  total: number,
): Promise<LibraryIssue | null> {
  const opening = openingOf(parts);
  let code: LibraryIssueCode | null = null;
  let last: LibraryIssueCode | null = null;
  let failed = 0;
  let streak = 0;
  for (const [index, part] of parts.entries()) {
    session.input.onProgress(index, total);
    const before = digests.length;
    const position = { index: index + 1, total: parts.length };
    const failure = await readPart({ session, opening, position, digests }, part, 0);
    if (failure) failed += 1;
    code ??= failure;
    last = failure;
    streak = digests.length > before ? 0 : streak + 1;
    if (streak === MAX_FAILED_STREAK) {
      failed += parts.length - index - 1;
      break;
    }
  }
  if (!code) return null;
  // 到最后一块还在失败，多半是断网或服务中断，不是这几块自己的问题。
  const interrupted = streak > 0 && last === "model-failed" && !session.input.acceptPartial;
  if (digests.length === 0 || interrupted) throw new LibraryError(last ?? code);
  return { code, detail: String(failed) };
}

interface PartContext {
  session: ReadSession;
  opening: { anchor: string; text: string } | null;
  position: { index: number; total: number };
  digests: string[];
}

/** 读一块；太长时对半拆开再读。返回失败的错误码，成功为 null。 */
async function readPart(
  context: PartContext,
  chunk: DocumentChunk,
  depth: number,
): Promise<LibraryIssueCode | null> {
  const { session, opening, digests } = context;
  try {
    const atStart = chunk.lines[0]?.anchor === opening?.anchor;
    const reply = await session.ask(
      chunkMessages(
        session.context,
        { ...context.position, opening: atStart ? null : (opening?.text ?? null) },
        renderChunk(chunk),
      ),
      chunkReplySchema,
    );
    const added = session.collector.add(chunk, reply.points);
    const digest = reply.digest ?? added.map((point) => point.text).join("；");
    digests.push(clip(digest, MAX_DIGEST_CHARS));
    return null;
  } catch (error) {
    const code = chunkFailureCode(error);
    if (!code) throw error;
    const halves = code === "too-long" && depth < MAX_SPLIT_DEPTH ? halveChunk(chunk) : null;
    if (!halves) return code;
    const before = digests.length;
    const first = await readPart(context, halves[0], depth + 1);
    // 前一半拆到最小仍然全部失败，后一半多半也一样，不再逐层重试。
    if (first && digests.length === before) return first;
    return (await readPart(context, halves[1], depth + 1)) ?? first;
  }
}

async function writeCard(session: ReadSession, digests: readonly string[]): Promise<CardDraft> {
  const { input, budget } = session;
  const written = digests.filter(Boolean);
  // 按全是汉字估算，目录和各部分小结平分剩下的篇幅。
  const available = Math.floor(budget.inputTokens * 1.5);
  const outline = clip(outlineOf(input.parsed), Math.min(MAX_OUTLINE_CHARS, available / 3));
  const each = Math.floor((available - outline.length) / Math.max(1, written.length)) - 4;
  const summaries = written.map(
    (digest, index) => `${index + 1}. ${clip(digest, Math.max(10, each))}`,
  );
  return (
    await session.ask(cardMessages(session.context, outline, summaries.join("\n")), cardReplySchema)
  ).card;
}

function outlineOf(document: ParsedDocument): string {
  return document.blocks
    .filter((block) => block.kind === "heading")
    .map((block) => `${"  ".repeat(Math.max(0, (block.level ?? 1) - 1))}${block.text}`)
    .join("\n");
}

function openingOf(parts: readonly DocumentChunk[]): PartContext["opening"] {
  const lines = parts[0]?.lines ?? [];
  const first = lines[0];
  if (!first) return null;
  let text = "";
  for (const line of lines) {
    if (text.length >= OPENING_CHARS) break;
    text += `${line.text}\n`;
  }
  return { anchor: first.anchor, text: clip(text.trim(), OPENING_CHARS) };
}

/** 口径太多时按顺序取放得下的部分，至少留出四分之三的上下文给正文。 */
function fitRules(rules: readonly string[], maxTokens: number): string[] {
  let remaining = maxTokens;
  return rules.filter((rule) => {
    remaining -= estimateTokens(rule) + 4;
    return remaining >= 0;
  });
}
