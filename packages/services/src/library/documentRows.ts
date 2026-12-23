import type {
  LibraryCardField,
  LibraryDate,
  LibraryDocument,
  LibraryDocumentStatus,
  LibraryFileFormat,
  LibraryIssue,
  LibraryIssueCode,
  LibraryRemoteInfo,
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
  /** 在线文档的来历，JSON；其他文档为 null。 */
  remote: string | null;
  /** 在排队，但它的账号现在用不了。 */
  blocked_code: LibraryIssueCode | null;
}

/** 来历随文档一起取出，列表里有多少篇都只查一次。 */
const REMOTE_INFO = `CASE d.source_kind WHEN 'connector' THEN (SELECT json_object(
    'connector', r.connector, 'accountId', r.account_id, 'seenAt', r.seen_at,
    'locations', json((SELECT json_group_array(json_object(
        'scopeId', l.id, 'scopeName', l.name, 'path', l.path)) FROM (
      SELECT s.id, s.name, m.path FROM remote_memberships m
      JOIN remote_scopes s ON s.id = m.scope_id
      WHERE m.document_id = d.id ORDER BY s.created_at, s.id) l)))
  FROM remote_documents r WHERE r.document_id = d.id) END`;

/** 按账号记一次，不逐篇改：几千篇在排队时账号会反复断开和恢复。 */
const BLOCKED_CODE = `CASE WHEN d.source_kind = 'connector' AND d.status = 'queued' THEN (
  SELECT a.issue_code FROM remote_documents r
  JOIN remote_accounts a ON a.connector = r.connector AND a.account_id = r.account_id
  WHERE r.document_id = d.id AND a.blocked_until > unixepoch('subsec') * 1000) END`;

export const SELECT_DOCUMENT = `SELECT d.*,
  (SELECT COUNT(*) FROM points p WHERE p.document_id = d.id) AS point_count,
  ${REMOTE_INFO} AS remote, ${BLOCKED_CODE} AS blocked_code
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
  const issueCode = row.issue_code ?? row.blocked_code;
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
    issue: issueCode
      ? { code: issueCode, ...(row.issue_detail ? { detail: row.issue_detail } : {}) }
      : null,
    sourceState: row.source_state,
    remote: row.remote ? (JSON.parse(row.remote) as LibraryRemoteInfo) : null,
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
