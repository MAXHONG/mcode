import type {
  LibraryCitation,
  LibraryDocument,
  LibraryPoint,
  LibraryRemoteInfo,
} from "@mcode/shared";
import { clipText } from "./resultText.js";

export const MAX_QUOTE_CHARS = 300;

/** 出处要显示的文档信息。 */
export type SourceDocument = Pick<
  LibraryDocument,
  "id" | "title" | "sourceUrl" | "sourceState" | "sourceModifiedAt"
> & { remote: Pick<LibraryRemoteInfo, "connector"> | null };

export interface AnswerSource {
  documentId: string;
  anchor: string | null;
  section: string | null;
  /** 给用户看的摘录，每行一条，合计不超过 300 字；核对时逐条核对。登记后不再改变。 */
  quotes: string[];
  /** 来源是整张表时，查到的第一行的定位符，读原文时从这里开始。 */
  firstRow: string | null;
  /** 内容是本轮刚从原文读出来的，不需要再核对。 */
  readFromOriginal: boolean;
  /** 之前轮次的出处，本轮还没有重新读到。 */
  earlier: LibraryCitation | null;
}

const compact = (text: string) => text.normalize("NFKC").replace(/[\s|]+/gu, "");

/**
 * 本轮给模型看过的全部来源。同一位置的同一条摘录始终是同一个编号；一个列表常有几十件事，
 * 它们位置相同、摘录不同，各有编号，用户才能逐条对照，核对时也不会漏掉哪一条。
 */
export class SourceRegistry {
  private readonly sources = new Map<string, AnswerSource>();
  private readonly labelByPlace = new Map<string, string>();
  private readonly labelByCitation = new Map<string, string>();
  private readonly documents = new Map<string, SourceDocument>();
  private readonly documentIdByLabel = new Map<string, string>();
  private readonly labelByDocumentId = new Map<string, string>();
  private readonly partlyRead = new Set<string>();

  addPoint(document: SourceDocument, point: LibraryPoint): string {
    const quotes = quoteLines(point.quote ?? "");
    const label = this.place(document, point, quotes, point.id);
    this.sources.get(label)!.earlier = null;
    return label;
  }

  addOriginal(
    document: SourceDocument,
    place: { anchor: string; section: string | null; text: string },
  ): string {
    const label = this.place(document, place, quoteLines(place.text));
    this.sources.get(label)!.readFromOriginal = true;
    return label;
  }

  /** 整张表：按条件统计出来的数量没有对应的某一行，只能引用表本身。 */
  addTable(document: SourceDocument, table: string, firstRow: string | null): string {
    const label = this.place(document, { anchor: null, section: table }, []);
    const source = this.sources.get(label)!;
    source.readFromOriginal = true;
    source.firstRow ??= firstRow;
    return label;
  }

  /** 统计过、但没有读全的表。答案下面要写明，不只靠模型自己说。 */
  markPartlyRead(document: SourceDocument, table: string): void {
    this.partlyRead.add(JSON.stringify([document.id, table]));
  }

  get partlyReadTables(): number {
    return this.partlyRead.size;
  }

  /** 从新到旧登记：同一条出处在几轮里都有时，以最近一轮为准。 */
  addEarlier(turnId: string, citation: LibraryCitation): void {
    const document = this.document(citation.documentId) ?? {
      id: citation.documentId,
      title: citation.title,
      sourceUrl: citation.sourceUrl,
      sourceState: citation.sourceState,
      sourceModifiedAt: citation.sourceModifiedAt,
      remote: citation.connector === undefined ? null : { connector: citation.connector },
    };
    const label = this.place(document, citation, quoteLines(citation.quote ?? ""));
    this.labelByCitation.set(`${turnId}/${citation.index}`, label);
    this.sources.get(label)!.earlier ??= citation;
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

  /** 没有定位符时只能精确到章节或工作表；手写的要点连摘录也没有，用 owner 区分。 */
  private place(
    document: SourceDocument,
    { anchor, section }: Pick<LibraryCitation, "anchor" | "section">,
    quotes: string[],
    owner: string | null = null,
  ): string {
    this.documentLabel(document);
    const key = JSON.stringify([
      document.id,
      anchor,
      anchor === null ? section : null,
      quotes.length > 0 ? compact(quotes.join("")) : owner,
    ]);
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
      quotes,
      firstRow: null,
      readFromOriginal: false,
      earlier: null,
    });
    return label;
  }
}

/** 节选两头的省略号不是原文，留着会让以后核对失败；放不下的一行截断，后面的不要。 */
function quoteLines(text: string): string[] {
  const lines: string[] = [];
  let room = MAX_QUOTE_CHARS;
  for (const line of text.split("\n")) {
    const quote = line.replace(/^[\s…]+|[\s…]+$/gu, "");
    if (!quote) continue;
    lines.push(clipText(quote, room));
    room -= quote.length + 1;
    if (room <= 0) break;
  }
  return lines;
}
