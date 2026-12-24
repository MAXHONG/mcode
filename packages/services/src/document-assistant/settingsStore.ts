import type { EditingAccountRef } from "#src/connectors/editing.js";
import { type AssistantDb, statement } from "./database.js";

const MAX_RECENT = 200;

/** 第一次修改、换账号或换模型提供方时，计划里多一段说明。 */
export function isFirstUse(
  db: AssistantDb,
  { connector, accountId }: EditingAccountRef,
  providerId: string,
): boolean {
  return (
    statement(
      db,
      "SELECT 1 FROM first_uses WHERE connector = ? AND account_id = ? AND provider_id = ?",
    ).get(connector, accountId, providerId) === undefined
  );
}

export function noteUse(
  db: AssistantDb,
  { connector, accountId }: EditingAccountRef,
  providerId: string,
): void {
  statement(
    db,
    `INSERT INTO first_uses (connector, account_id, provider_id) VALUES (?, ?, ?)
    ON CONFLICT DO NOTHING`,
  ).run(connector, accountId, providerId);
}

/** 几个账号都能打开时用户选的那一个，按文档记。 */
export function rememberedAccount(
  db: AssistantDb,
  connector: string,
  pageKey: string,
): string | null {
  const row = statement(
    db,
    "SELECT account_id AS accountId FROM page_accounts WHERE connector = ? AND page_key = ?",
  ).get(connector, pageKey) as { accountId: string } | undefined;
  return row?.accountId ?? null;
}

export function rememberAccount(
  db: AssistantDb,
  { connector, accountId }: EditingAccountRef,
  pageKey: string,
  now: number,
): void {
  statement(
    db,
    `INSERT INTO page_accounts (connector, page_key, account_id, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT DO UPDATE SET account_id = excluded.account_id, updated_at = excluded.updated_at`,
  ).run(connector, pageKey, accountId, now);
}

const RECENT_KEY = "recent-documents";

/** 默认记；用户关掉以后一篇都不记。 */
export function isRecentEnabled(db: AssistantDb): boolean {
  const row = statement(db, "SELECT value FROM settings WHERE key = ?").get(RECENT_KEY) as
    | { value: string }
    | undefined;
  return row?.value !== "off";
}

export function setRecentEnabled(db: AssistantDb, enabled: boolean): void {
  statement(
    db,
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT DO UPDATE SET value = excluded.value",
  ).run(RECENT_KEY, enabled ? "on" : "off");
  if (!enabled) statement(db, "DELETE FROM recent_documents").run();
}

export function noteRecent(db: AssistantDb, libraryId: string, now: number): void {
  if (!isRecentEnabled(db)) return;
  statement(
    db,
    `INSERT INTO recent_documents (library_id, opened_at) VALUES (?, ?)
    ON CONFLICT DO UPDATE SET opened_at = excluded.opened_at`,
  ).run(libraryId, now);
  statement(
    db,
    `DELETE FROM recent_documents WHERE library_id NOT IN
      (SELECT library_id FROM recent_documents ORDER BY opened_at DESC LIMIT ?)`,
  ).run(MAX_RECENT);
}

export function listRecent(db: AssistantDb, limit: number): string[] {
  const rows = statement(
    db,
    "SELECT library_id AS id FROM recent_documents ORDER BY opened_at DESC, rowid DESC LIMIT ?",
  ).all(limit) as Array<{ id: string }>;
  return rows.map(({ id }) => id);
}
