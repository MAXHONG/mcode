import type { LibraryCitation, LibraryDocument, LibraryPoint } from "@mcode/shared";
import { clipText } from "./resultText.js";

const MAX_QUOTE_CHARS = 300;

/** 出处要显示的文档信息。 */
export type SourceDocument = Pick<
  LibraryDocument,
  "id" | "title" | "sourceUrl" | "sourceState" | "sourceModifiedAt"
>;

export interface AnswerSource {
  documentId: string;
  anchor: string | null;
  section: string | null;
  /** 给用户看的摘录，合计不超过 300 字；核对时逐条核对。 */
  quotes: string[];
  /** 内容是本轮刚从原文读出来的，不需要再核对。 */
  readFromOriginal: boolean;
  /** 之前轮次的出处，本轮还没有重新读到。 */
  earlier: LibraryCitation | null;
}

const compact = (text: string) => text.normalize("NFKC").replace(/\s+/gu, "");

/** 本轮给模型看过的全部来源。同一份文档的同一位置始终是同一个编号。 */
export class SourceRegistry {
  private readonly sources = new Map<string, AnswerSource>();
  private readonly labelByPlace = new Map<string, string>();
  private readonly labelByCitation = new Map<string, string>();
  private readonly documents = new Map<string, SourceDocument>();
  private readonly documentIdByLabel = new Map<string, string>();
  private readonly labelByDocumentId = new Map<string, string>();

  addPoint(document: SourceDocument, point: LibraryPoint): string {
    const label = this.place(document, point.anchor, point.section);
    const source = this.sources.get(label)!;
    // 刚读到的原文比要点里存的摘录新，不用旧摘录覆盖。
    if (!point.quote || source.readFromOriginal) return label;
    if (source.earlier) {
      // 重新整理后旧摘录可能已经不在原文里，以资料库现在的摘录为准。
      source.earlier = null;
      source.quotes = [];
    }
    appendQuote(source, point.quote);
    return label;
  }

  addOriginal(
    document: SourceDocument,
    place: { anchor: string; section: string | null; text: string },
  ): string {
    const label = this.place(document, place.anchor, place.section);
    const source = this.sources.get(label)!;
    const current = compact(place.text);
    if (!source.quotes.length || !source.quotes.every((quote) => current.includes(compact(quote))))
      // 节选两头的省略号不是原文，留着会让以后核对失败。
      source.quotes = [clipText(place.text.replace(/^[\s…]+|[\s…]+$/gu, ""), MAX_QUOTE_CHARS)];
    source.readFromOriginal = true;
    return label;
  }

  /** 整张表：按条件统计出来的数量没有对应的某一行，只能引用表本身。 */
  addTable(document: SourceDocument, table: string): string {
    const label = this.place(document, null, table);
    this.sources.get(label)!.readFromOriginal = true;
    return label;
  }

  addEarlier(turnId: string, citation: LibraryCitation): void {
    const label = this.place(
      {
        id: citation.documentId,
        title: citation.title,
        sourceUrl: citation.sourceUrl,
        sourceState: citation.sourceState,
        sourceModifiedAt: citation.sourceModifiedAt,
      },
      citation.anchor,
      citation.section,
    );
    this.labelByCitation.set(`${turnId}/${citation.index}`, label);
    const source = this.sources.get(label)!;
    source.earlier = citation;
    for (const quote of citation.quote?.split("\n") ?? [])
      if (quote.trim()) appendQuote(source, quote);
  }

  labelOfEarlier(turnId: string, index: number): string | null {
    return this.labelByCitation.get(`${turnId}/${index}`) ?? null;
  }

  source(label: string): AnswerSource | null {
    return this.sources.get(label) ?? null;
  }

  document(id: string): SourceDocument | null {
    return this.documents.get(id) ?? null;
  }

  documentLabel(document: SourceDocument): string {
    this.documents.set(document.id, document);
    const known = this.labelByDocumentId.get(document.id);
    if (known) return known;
    const label = `D${this.labelByDocumentId.size + 1}`;
    this.labelByDocumentId.set(document.id, label);
    this.documentIdByLabel.set(label, document.id);
    return label;
  }

  documentByLabel(label: string): SourceDocument | null {
    const id = this.documentIdByLabel.get(label.toUpperCase());
    return id === undefined ? null : this.document(id);
  }

  private place(document: SourceDocument, anchor: string | null, section: string | null): string {
    this.documentLabel(document);
    // 没有定位符时只能精确到章节或工作表。
    const key = JSON.stringify([document.id, anchor, anchor === null ? section : null]);
    const known = this.labelByPlace.get(key);
    if (known) {
      this.sources.get(known)!.section ??= section;
      return known;
    }
    const label = `S${this.sources.size + 1}`;
    this.labelByPlace.set(key, label);
    this.sources.set(label, {
      documentId: document.id,
      anchor,
      section,
      quotes: [],
      readFromOriginal: false,
      earlier: null,
    });
    return label;
  }
}

/** 一段原文常归纳出几条要点；都放得下时一起显示，不截断已有的。 */
function appendQuote(source: AnswerSource, quote: string): void {
  const text = quote.trim();
  if (!text || source.quotes.includes(text)) return;
  const used = source.quotes.reduce((total, item) => total + item.length + 1, 0);
  if (used === 0) source.quotes.push(clipText(text, MAX_QUOTE_CHARS));
  else if (used + text.length <= MAX_QUOTE_CHARS) source.quotes.push(text);
}
