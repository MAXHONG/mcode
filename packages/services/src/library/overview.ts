import type {
  LibraryFacet,
  LibraryIssueCode,
  LibraryOverview,
  LibrarySettings,
} from "@mcode/shared";
import type { LibraryDb } from "./database.js";
import { listRules, readSettings } from "./settingsStore.js";
import { CLAIM_STALE_MS } from "./readingClaims.js";

const MAX_FACETS = 50;

export function countPending(db: LibraryDb): number {
  const row = db
    .prepare("SELECT COUNT(*) AS count FROM documents WHERE status IN ('queued', 'reading')")
    .get() as { count: number };
  return row.count;
}

/** 已有的部门写法，供整理新文档时沿用，常用的在前。 */
export function listDepartments(db: LibraryDb): string[] {
  const rows = db
    .prepare(
      `SELECT department FROM documents WHERE department IS NOT NULL
      GROUP BY department ORDER BY COUNT(*) DESC, department LIMIT ?`,
    )
    .all(MAX_FACETS) as Array<{ department: string }>;
  return rows.map((row) => row.department);
}

/** 数量与按部门筛选的规则一致：包含关系匹配，文档或它的任意一条要点符合都算。 */
function departmentFacets(db: LibraryDb): LibraryFacet[] {
  const pairs = db
    .prepare(
      `SELECT id AS document_id, department_key FROM documents WHERE department_key IS NOT NULL
      UNION SELECT document_id, department_key FROM points WHERE department_key IS NOT NULL`,
    )
    .all() as Array<{ document_id: string; department_key: string }>;
  const documentsByKey = new Map<string, Set<string>>();
  for (const { document_id: id, department_key: key } of pairs) {
    const documents = documentsByKey.get(key) ?? new Set();
    documentsByKey.set(key, documents.add(id));
  }
  const values = db
    .prepare(
      `SELECT department AS value, department_key AS key FROM documents
      WHERE department_key IS NOT NULL GROUP BY department_key`,
    )
    .all() as Array<{ value: string; key: string }>;
  return values
    .map(({ value, key }) => {
      const matched = new Set<string>();
      for (const [other, documents] of documentsByKey)
        if (other.includes(key)) for (const id of documents) matched.add(id);
      return { value, count: matched.size };
    })
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
    .slice(0, MAX_FACETS);
}

/** 模型可能刚在另一个窗口指定或取消，以库里的设置为准，不等本进程的队列再跑一次。 */
function currentPauseReason(
  settings: LibrarySettings,
  known: LibraryIssueCode | null,
): LibraryIssueCode | null {
  if (!settings.readerModel) return "model-not-selected";
  return known === "model-not-selected" ? null : known;
}

export function readOverview(
  db: LibraryDb,
  context: { pauseReason: LibraryIssueCode | null; storageDir: string; now: number },
): LibraryOverview {
  const counts = db
    .prepare(
      `SELECT COUNT(*) AS total,
        ${["listed", "ready", "queued", "reading", "partial", "failed"]
          .map((status) => `COALESCE(SUM(status = '${status}'), 0) AS ${status}`)
          .join(", ")},
        COALESCE(SUM(source_state = 'changed'), 0) AS changed,
        COALESCE(SUM(source_state = 'missing'), 0) AS missing,
        COALESCE(SUM(source_state = 'no-access'), 0) AS noAccess,
        COALESCE(SUM(starred), 0) AS starred
      FROM documents`,
    )
    .get() as LibraryOverview["counts"];
  const current = db
    .prepare(
      `SELECT id AS documentId, title, progress_done AS done, progress_total AS total
      FROM documents WHERE status = 'reading' AND claimed_at > ? LIMIT 1`,
    )
    .get(context.now - CLAIM_STALE_MS) as LibraryOverview["queue"]["current"] | undefined;
  const settings = readSettings(db);
  const pending = counts.queued + counts.reading;
  const pauseReason = currentPauseReason(settings, context.pauseReason);
  const docTypes = db
    .prepare(
      `SELECT doc_type AS value, COUNT(*) AS count FROM documents WHERE doc_type IS NOT NULL
      GROUP BY doc_type ORDER BY count DESC, value LIMIT ?`,
    )
    .all(MAX_FACETS) as unknown as LibraryFacet[];
  return {
    counts,
    queue: current
      ? { state: "running", pauseReason: null, current }
      : {
          state: pending === 0 ? "idle" : pauseReason ? "paused" : "running",
          pauseReason: pending === 0 ? null : pauseReason,
          current: null,
        },
    departments: departmentFacets(db),
    docTypes,
    rules: listRules(db),
    settings,
    storageDir: context.storageDir,
  };
}
