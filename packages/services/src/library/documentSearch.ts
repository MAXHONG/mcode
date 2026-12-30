import type { LibraryFacet, LibraryListItem, LibraryListResult, LibraryMatch } from "@mcode/shared";
import type { LibraryDocumentPage, LibraryPointResult } from "./catalog.js";
import type { LibraryDb } from "./database.js";
import { departmentKey, toDocument } from "./documentRows.js";
import { getRows } from "./documentStore.js";
import type { ListQuery, PointQuery, ScopeQuery } from "./inputSchemas.js";
import { type PointRow, toPoint } from "./pointStore.js";
import { normalizeTerms, splitSearchQuery } from "./searchText.js";

type Params = Record<string, string | number>;

const MAX_MATCHES = 3;
const MAX_SPREADSHEETS = 5;
const MAX_DEPARTMENT_NAMES = 8;

/** 停止同步是用户自己选的，不算需要处理。 */
const ATTENTION = `(d.status IN ('failed', 'partial')
  OR d.source_state NOT IN ('current', 'detached'))`;

/** 公司收回权限后，以前提取的内容也不再用来回答；没有算进去的份数由覆盖说明列出。 */
const READABLE = "d.source_state <> 'no-access'";

/** 绑定搜索词，返回“命中了几个词”的表达式。 */
function countHits(
  terms: readonly string[],
  params: Params,
  hit: (term: string, index: number) => string,
): string {
  if (terms.length === 0) return "0";
  return terms
    .map((term, index) => {
      params[`t${index}`] = term;
      return `(${hit(`:t${index}`, index)})`;
    })
    .join(" + ");
}

/** 两个闭区间有交集；没有日期的行不满足。 */
function rangeCondition(scope: ScopeQuery, params: Params): string {
  const parts = ["date_from IS NOT NULL"];
  if (scope.from) {
    params.from = scope.from;
    parts.push("date_to >= :from");
  }
  if (scope.to) {
    params.to = scope.to;
    parts.push("date_from <= :to");
  }
  return parts.join(" AND ");
}

/**
 * 文档级筛选：文档自己的部门、日期，或它任意一条要点符合都算，综合周报里常有其他部门的事项。
 * includeUnknown 用于查原文：没整理好的文档还没有部门和日期，不能当作不相关。
 */
function documentConditions(scope: ScopeQuery, params: Params, includeUnknown: boolean): string[] {
  const conditions: string[] = [];
  const department = departmentKey(scope.department ?? null);
  if (department) {
    params.department = department;
    conditions.push(`(instr(d.department_key, :department) > 0
      OR d.id IN (SELECT document_id FROM points WHERE instr(department_key, :department) > 0)
      ${includeUnknown ? "OR d.department_key IS NULL" : ""})`);
  }
  if (scope.from || scope.to) {
    const inRange = rangeCondition(scope, params);
    conditions.push(`(d.id IN (SELECT id FROM documents WHERE ${inRange}
      UNION SELECT document_id FROM points WHERE ${inRange})
      ${includeUnknown ? "OR d.date_from IS NULL" : ""})`);
  }
  if (scope.documentIds) {
    params.ids = JSON.stringify(scope.documentIds);
    conditions.push("d.id IN (SELECT value FROM json_each(:ids))");
  }
  return conditions;
}

/**
 * 逐份文档计算命中词数，结果列为 id、hits、title_hits、order_date、imported_at。
 * 在线文档所在的知识库名和文件夹也参与匹配。
 * 没有日期的文档按原文件修改时间排，避免刚导入的文档沉到最后。
 */
function scoredDocuments(
  terms: readonly string[],
  conditions: readonly string[],
  params: Params,
): string {
  const hits = countHits(
    terms,
    params,
    (term, index) =>
      `instr(d.search_text, ${term}) > 0 OR COALESCE(h.h${index}, 0) OR COALESCE(l.l${index}, 0)`,
  );
  const titleHits = countHits(terms, params, (term) => `instr(d.search_title, ${term}) > 0`);
  const pointHits = terms.map((_, index) => `MAX(instr(search_text, :t${index}) > 0) AS h${index}`);
  const locationHits = terms.map(
    (_, index) => `MAX(instr(s.search_name, :t${index}) > 0
      OR instr(m.search_path, :t${index}) > 0) AS l${index}`,
  );
  return `SELECT d.id, ${hits} AS hits, ${titleHits} AS title_hits, d.imported_at,
      COALESCE(d.date_to, strftime('%Y-%m-%d', d.source_modified_at / 1000, 'unixepoch')) AS order_date
    FROM documents d
    ${
      terms.length
        ? `LEFT JOIN (SELECT document_id, ${pointHits.join(", ")} FROM points GROUP BY document_id) h
            ON h.document_id = d.id
          LEFT JOIN (SELECT m.document_id, ${locationHits.join(", ")} FROM remote_memberships m
            JOIN remote_scopes s ON s.id = m.scope_id GROUP BY m.document_id) l
            ON l.document_id = d.id`
        : ""
    }
    ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}`;
}

const DOCUMENT_ORDER = "ORDER BY hits DESC, title_hits DESC, order_date DESC, imported_at DESC, id";

/** 列表条件选出的文档；includeUnknown 时，没有写日期、部门或类型的也留下。 */
function listedDocuments(query: ListQuery, includeUnknown: boolean) {
  const terms = splitSearchQuery(query.query ?? "");
  const params: Params = {};
  const conditions = documentConditions(query, params, includeUnknown);
  if (query.status === "attention") conditions.push(ATTENTION);
  else if (query.status === "no-access") conditions.push("d.source_state = 'no-access'");
  else if (query.status) {
    params.status = query.status;
    conditions.push("d.status = :status");
  }
  if (query.docType) {
    params.docType = query.docType;
    conditions.push(`(d.doc_type = :docType ${includeUnknown ? "OR d.doc_type IS NULL" : ""})`);
  }
  if (query.starredOnly) conditions.push("d.starred = 1");
  if (query.readableOnly) conditions.push(READABLE);
  if (query.connector) {
    params.connector = query.connector;
    conditions.push(
      "d.id IN (SELECT document_id FROM remote_documents WHERE connector = :connector)",
    );
  }
  if (query.sourceScopeId) {
    params.scopeId = query.sourceScopeId;
    conditions.push(
      "d.id IN (SELECT document_id FROM remote_memberships WHERE scope_id = :scopeId)",
    );
  }
  const scored = scoredDocuments(terms, conditions, params);
  return { terms, params, matched: `FROM (${scored}) WHERE ${terms.length ? "hits > 0" : "1"}` };
}

function countDocuments(db: LibraryDb, query: ListQuery, includeUnknown: boolean): number {
  const { matched, params } = listedDocuments(query, includeUnknown);
  const row = db.prepare(`SELECT COUNT(*) AS total ${matched}`).get(params) as { total: number };
  return row.total;
}

/** 只因卡片上没有日期、部门或类型而没有列出的文档数。 */
export function countUnknownDocuments(db: LibraryDb, query: ListQuery): number {
  if (!query.from && !query.to && !query.department && !query.docType) return 0;
  return countDocuments(db, query, true) - countDocuments(db, query, false);
}

/**
 * 标题符合、但读不到的文档数，其中只差授权的、用户自己能补的另外数出来，回答时要说明。只看标题：以前整理过的内容也不能再用。
 * 没整理过的没有日期和部门，按可能符合算。
 */
export function countRefusedDocuments(
  db: LibraryDb,
  query: ListQuery,
): Pick<LibraryDocumentPage, "noAccess" | "unauthorized" | "grantable"> {
  const wanted: ListQuery = { ...query, status: "no-access", readableOnly: false };
  const { terms, params, matched } = listedDocuments(wanted, true);
  if (terms.length === 0) return { noAccess: 0, unauthorized: 0, grantable: 0 };
  const row = db
    .prepare(
      `SELECT COUNT(*) AS noAccess, COUNT(*) FILTER (WHERE id IN (SELECT id FROM documents
          WHERE issue_code = 'source-not-authorized')) AS unauthorized,
        COUNT(*) FILTER (WHERE id IN (SELECT id FROM documents WHERE
          issue_code = 'source-not-authorized' AND issue_detail IS NOT NULL)) AS grantable
      ${matched} AND title_hits > 0`,
    )
    .get(params);
  return row as { noAccess: number; unauthorized: number; grantable: number };
}

export function listDocuments(db: LibraryDb, query: ListQuery): LibraryListResult {
  const { terms, params, matched } = listedDocuments(query, false);
  const total = countDocuments(db, query, false);
  const page = db
    .prepare(`SELECT id ${matched} ${DOCUMENT_ORDER} LIMIT :limit OFFSET :offset`)
    .all({ ...params, limit: query.limit, offset: query.offset }) as Array<{ id: string }>;
  const ids = page.map((row) => row.id);
  const rows = getRows(db, ids);
  const matches = terms.length ? pointMatches(db, ids, terms) : new Map<string, LibraryMatch[]>();
  const items = ids.flatMap((id): LibraryListItem[] => {
    const row = rows.get(id);
    return row ? [{ ...toDocument(row), matches: matches.get(id) ?? [] }] : [];
  });
  return { items, total };
}

function pointMatches(
  db: LibraryDb,
  documentIds: readonly string[],
  terms: readonly string[],
): Map<string, LibraryMatch[]> {
  const params: Params = { ids: JSON.stringify(documentIds), max: MAX_MATCHES };
  const hits = countHits(terms, params, (term) => `instr(search_text, ${term}) > 0`);
  const rows = db
    .prepare(
      `SELECT document_id, text, section FROM (
        SELECT document_id, text, section, ROW_NUMBER() OVER (
          PARTITION BY document_id ORDER BY hits DESC, position) AS rank
        FROM (SELECT document_id, text, section, position, ${hits} AS hits FROM points
          WHERE document_id IN (SELECT value FROM json_each(:ids)))
        WHERE hits > 0)
      WHERE rank <= :max ORDER BY document_id, rank`,
    )
    .all(params) as unknown as Array<LibraryMatch & { document_id: string }>;
  const matches = new Map<string, LibraryMatch[]>();
  for (const { document_id: id, text, section } of rows)
    matches.set(id, [...(matches.get(id) ?? []), { text, section }]);
  return matches;
}

/** 按与条件的相关程度排好序的文档，用来逐份打开原文。 */
export function rankForOriginals(
  db: LibraryDb,
  scope: ScopeQuery,
  terms: readonly string[],
): string[] {
  const params: Params = {};
  const conditions = documentConditions(scope, params, true);
  // 点名要查的留下，由打开原文时说明没有权限，不能悄悄少查一份。
  if (!scope.documentIds) conditions.push(READABLE);
  const scored = scoredDocuments(terms, conditions, params);
  const rows = db.prepare(`SELECT id FROM (${scored}) ${DOCUMENT_ORDER}`).all(params);
  return (rows as Array<{ id: string }>).map((row) => row.id);
}

function spreadsheetsIn(db: LibraryDb, scope: ScopeQuery): LibraryPointResult["spreadsheets"] {
  const params: Params = {};
  const conditions = [
    "d.format IN ('xlsx', 'csv')",
    READABLE,
    ...documentConditions(scope, params, true),
  ];
  const ids = (
    db
      .prepare(
        `SELECT d.id FROM documents d WHERE ${conditions.join(" AND ")}
        ORDER BY d.date_to DESC, d.imported_at DESC, d.id`,
      )
      .all(params) as Array<{ id: string }>
  ).map((row) => row.id);
  const shown = ids.slice(0, MAX_SPREADSHEETS);
  const rows = getRows(db, shown);
  return {
    total: ids.length,
    documents: shown.flatMap((id) => {
      const row = rows.get(id);
      return row ? [toDocument(row)] : [];
    }),
  };
}

/**
 * 查要点。要点没有日期或部门时用文档的；都没有的不能判断是否符合，单独计入 undated 和 noDepartment。
 * 要点自己命中的排在只有文档标题或关键词命中的前面。
 */
export function searchPoints(db: LibraryDb, query: PointQuery): LibraryPointResult {
  const terms = normalizeTerms(query.terms);
  const params: Params = {};
  const own = countHits(terms, params, (term) => `instr(p.search_text, ${term}) > 0`);
  const all = countHits(
    terms,
    params,
    (term) => `instr(p.search_text, ${term}) > 0 OR instr(d.search_title, ${term}) > 0
      OR instr(d.search_keywords, ${term}) > 0`,
  );
  const conditions = [READABLE];
  const department = departmentKey(query.department ?? null);
  if (query.documentIds) {
    params.ids = JSON.stringify(query.documentIds);
    conditions.push("p.document_id IN (SELECT value FROM json_each(:ids))");
  }
  if (terms.length) {
    params.minimum = query.match === "all" ? terms.length : 1;
    conditions.push(`${all} >= :minimum`);
  }
  const candidates = `WITH candidates AS (
    SELECT p.id, p.document_id, p.position, ${own} AS own_hits, ${all} AS hits,
      COALESCE(p.department_key, d.department_key) AS department_key,
      COALESCE(p.department, d.department) AS department,
      CASE WHEN p.date_from IS NULL THEN d.date_from ELSE p.date_from END AS date_from,
      CASE WHEN p.date_from IS NULL THEN d.date_to ELSE p.date_to END AS date_to
    FROM points p JOIN documents d ON d.id = p.document_id
    WHERE ${conditions.join(" AND ")})`;
  const dated = Boolean(query.from || query.to);
  const inRange = dated ? rangeCondition(query, params) : "1";
  if (department) params.department = department;
  const isDirect = terms.length ? "own_hits >= :minimum" : "1";
  const inDepartment = department ? "instr(department_key, :department) > 0" : "1";
  const counts = db
    .prepare(
      `${candidates} SELECT COALESCE(SUM(${inDepartment} AND ${inRange}), 0) AS total,
        COALESCE(SUM(${inDepartment} AND ${inRange} AND ${isDirect}), 0) AS direct,
        COALESCE(SUM((${inDepartment} OR department_key IS NULL) AND date_from IS NULL), 0) AS undated,
        COALESCE(SUM(department_key IS NULL AND ${inRange}), 0) AS no_department FROM candidates`,
    )
    .get(params) as { total: number; direct: number; undated: number; no_department: number };
  const page = db
    .prepare(
      `${candidates} SELECT p.*
      FROM (SELECT * FROM candidates WHERE ${inDepartment} AND ${inRange}) c
      JOIN points p ON p.id = c.id
      ORDER BY c.own_hits DESC, c.hits DESC, c.date_to DESC, c.document_id, c.position
      LIMIT :limit OFFSET :offset`,
    )
    .all({ ...params, limit: query.limit, offset: query.offset }) as unknown as PointRow[];
  const departments = department
    ? (db
        .prepare(
          `${candidates} SELECT MIN(department) AS value, COUNT(*) AS count,
            COUNT(*) OVER () AS names FROM candidates
          WHERE ${inDepartment} AND ${inRange}
          GROUP BY department_key ORDER BY count DESC, value LIMIT ${MAX_DEPARTMENT_NAMES}`,
        )
        .all(params) as unknown as Array<LibraryFacet & { names: number }>)
    : [];
  const documents = getRows(db, [...new Set(page.map((row) => row.document_id))]);
  return {
    items: page.flatMap((row) => {
      const document = documents.get(row.document_id);
      return document ? [{ point: toPoint(row), document: toDocument(document) }] : [];
    }),
    total: counts.total,
    direct: counts.direct,
    undated: dated ? counts.undated : 0,
    noDepartment: department ? counts.no_department : 0,
    departments: departments.map(({ value, count }) => ({ value, count })),
    departmentCount: departments[0]?.names ?? 0,
    spreadsheets: spreadsheetsIn(db, query),
  };
}
