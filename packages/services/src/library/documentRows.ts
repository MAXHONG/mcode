import type {
  LibraryCardField,
  LibraryDate,
  LibraryDocument,
  LibraryDocumentStatus,
  LibraryFileFormat,
  LibraryIssue,
  LibraryIssueCode,
  LibrarySourceKind,
  LibrarySourceState,
} from "@mcode/shared";
import type { LibraryDb } from "./database.js";
import { normalizeForSearch } from "./searchText.js";

export interface DateColumns {
  date_from: string | null;
  date_to: string | null;
  date_text: string | null;
}

export interface DocumentRow extends DateColumns {
  id: string;
  source_kind: LibrarySourceKind;
  source_key: string;
  source_path: string | null;
  source_url: string | null;
  source_state: LibrarySourceState;
  source_modified_at: number;
  file_name: string;
  format: LibraryFileFormat;
  size_bytes: number;
  content_hash: string;
  read_hash: string | null;
  title: string;
  summary: string;
  doc_type: string | null;
  department: string | null;
  keywords: string;
  edited_fields: string;
  starred: number;
  status: LibraryDocumentStatus;
  issue_code: LibraryIssueCode | null;
  issue_detail: string | null;
  content_revision: number;
  revision: number;
  attempts: number;
  progress_total: number;
  imported_at: number;
  read_at: number | null;
  updated_at: number;
  point_count: number;
}

export const SELECT_DOCUMENT = `SELECT d.*,
  (SELECT COUNT(*) FROM points p WHERE p.document_id = d.id) AS point_count
  FROM documents d`;

export function dateOf(row: DateColumns): LibraryDate | null {
  return row.date_from && row.date_to
    ? { from: row.date_from, to: row.date_to, text: row.date_text ?? row.date_from }
    : null;
}

export function dateParams(date: LibraryDate | null) {
  return {
    date_from: date?.from ?? null,
    date_to: date?.to ?? null,
    date_text: date?.text ?? null,
  };
}

/** 归一化后的部门名；空白部门视为没有。 */
export function departmentKey(department: string | null): string | null {
  return (department && normalizeForSearch(department)) || null;
}

/** 各部分归一化后按行拼接：搜索词不含空白，因此不会跨字段误命中。 */
export function joinSearchText(parts: ReadonlyArray<string | null>): string {
  return parts
    .map((part) => (part ? normalizeForSearch(part) : ""))
    .filter(Boolean)
    .join("\n");
}

export function issueParams(issue: LibraryIssue | null) {
  return { issue_code: issue?.code ?? null, issue_detail: issue?.detail ?? null };
}

export function editedFieldsOf(row: Pick<DocumentRow, "edited_fields">): LibraryCardField[] {
  return JSON.parse(row.edited_fields) as LibraryCardField[];
}

export function toDocument(row: DocumentRow): LibraryDocument {
  return {
    id: row.id,
    sourceKind: row.source_kind,
    sourcePath: row.source_path,
    sourceUrl: row.source_url,
    fileName: row.file_name,
    format: row.format,
    sizeBytes: row.size_bytes,
    title: row.title,
    summary: row.summary,
    docType: row.doc_type,
    department: row.department,
    date: dateOf(row),
    keywords: JSON.parse(row.keywords) as string[],
    editedFields: editedFieldsOf(row),
    starred: row.starred === 1,
    status: row.status,
    issue: row.issue_code
      ? { code: row.issue_code, ...(row.issue_detail ? { detail: row.issue_detail } : {}) }
      : null,
    sourceState: row.source_state,
    pointCount: row.point_count,
    sourceModifiedAt: row.source_modified_at,
    importedAt: row.imported_at,
    readAt: row.read_at,
    updatedAt: row.updated_at,
    revision: row.revision,
  };
}

export type DocumentCard = Pick<
  LibraryDocument,
  "title" | "summary" | "docType" | "department" | "date" | "keywords"
>;

/** 卡片只从这里写入，保证搜索列和显示内容一致。 */
export function writeCard(db: LibraryDb, id: string, fileName: string, card: DocumentCard): void {
  db.prepare(
    `UPDATE documents SET title = :title, summary = :summary, doc_type = :doc_type,
      department = :department, department_key = :department_key, date_from = :date_from,
      date_to = :date_to, date_text = :date_text, keywords = :keywords,
      search_title = :search_title, search_keywords = :search_keywords, search_text = :search_text
    WHERE id = :id`,
  ).run({
    id,
    title: card.title,
    summary: card.summary,
    doc_type: card.docType,
    department: card.department,
    department_key: departmentKey(card.department),
    ...dateParams(card.date),
    keywords: JSON.stringify(card.keywords),
    search_title: normalizeForSearch(card.title),
    search_keywords: joinSearchText(card.keywords),
    search_text: joinSearchText([
      card.title,
      card.summary,
      ...card.keywords,
      card.department,
      card.docType,
      fileName,
    ]),
  });
}
