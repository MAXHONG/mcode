import type { LibraryCitation } from "@mcode/shared";
import type { LibraryCatalog } from "#src/library/catalog.js";
import { withAbort } from "./abort.js";
import type { AnswerSource, SourceRegistry } from "./sourceRegistry.js";

const CHECK_CONCURRENCY = 4;
const CHECK_TIMEOUT_MS = 30_000;

/** 重新打开原文核对答案引用的摘录。整体超时后，还没核对完的标为未核对，不影响答案本身。 */
export async function checkCitations(
  catalog: LibraryCatalog,
  registry: SourceRegistry,
  labels: readonly string[],
  signal: AbortSignal,
): Promise<LibraryCitation[]> {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(CHECK_TIMEOUT_MS)]);
  const citations = labels.map((label, position) => describe(registry, label, position + 1));
  // 同一份文档的放在一起核对：资料库只缓存最近几份解析结果，来回切换会反复解析。
  const pending = citations
    .map((citation, position) => ({ citation, source: registry.source(labels[position]!)! }))
    .sort((left, right) => left.citation.documentId.localeCompare(right.citation.documentId));
  const worker = async () => {
    for (let next = pending.shift(); next && !limit.aborted; next = pending.shift())
      await checkCitation(catalog, next.citation, next.source, limit);
  };
  await Promise.all(Array.from({ length: CHECK_CONCURRENCY }, worker));
  signal.throwIfAborted();
  return citations;
}

function describe(registry: SourceRegistry, label: string, index: number): LibraryCitation {
  const source = registry.source(label)!;
  const document = registry.document(source.documentId)!;
  return {
    index,
    documentId: source.documentId,
    title: document.title,
    section: source.section,
    anchor: source.anchor,
    quote: source.quotes.length > 0 ? source.quotes.join("\n") : null,
    sourceUrl: document.sourceUrl,
    ...(document.remote ? { connector: document.remote.connector } : {}),
    verified: false,
    sourceState: document.sourceState,
    sourceModifiedAt: document.sourceModifiedAt,
  };
}

async function checkCitation(
  catalog: LibraryCatalog,
  citation: LibraryCitation,
  source: AnswerSource,
  signal: AbortSignal,
): Promise<void> {
  try {
    const document = await withAbort(catalog.getDocument(citation.documentId), signal);
    if (!document) {
      citation.sourceState = "missing";
      return;
    }
    citation.title = document.title;
    citation.sourceUrl = document.sourceUrl;
    citation.sourceState = document.sourceState;
    citation.sourceModifiedAt = document.sourceModifiedAt;
    if (document.sourceState === "missing" || document.sourceState === "no-access") return;
    citation.verified = await isVerified(catalog, source, document.sourceModifiedAt, signal);
  } catch {
    // 打不开原文或超时都只说明这一条没有核对到。
    citation.verified = false;
  }
}

async function isVerified(
  catalog: LibraryCatalog,
  source: AnswerSource,
  sourceModifiedAt: number,
  signal: AbortSignal,
): Promise<boolean> {
  if (source.readFromOriginal) return true;
  if (source.quotes.length === 0)
    // 整张表没有摘录可比对；原文件没有变过时，之前的核对结果仍然有效。
    return (
      source.earlier?.verified === true && source.earlier.sourceModifiedAt === sourceModifiedAt
    );
  for (const quote of source.quotes) {
    const { documentId, anchor } = source;
    if (!(await withAbort(catalog.verifyQuote({ documentId, anchor, quote }, signal), signal)))
      return false;
  }
  return true;
}
