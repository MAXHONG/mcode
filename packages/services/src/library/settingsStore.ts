import { randomUUID } from "node:crypto";
import {
  LIBRARY_LIMITS,
  LibraryError,
  type LibraryRule,
  type LibrarySettings,
} from "@mcode/shared";
import type { LibraryDb } from "./database.js";
import { settingsSchema } from "./inputSchemas.js";

const MODELS_KEY = "models";

/** 读不懂的设置按未指定模型处理：宁可停下来，也不把资料发给不确定的模型。 */
export function readSettings(db: LibraryDb): LibrarySettings {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(MODELS_KEY) as
    | { value: string }
    | undefined;
  const parsed = row ? settingsSchema.safeParse(JSON.parse(row.value)) : null;
  return parsed?.success ? parsed.data : { readerModel: null, answerModel: null };
}

export function writeSettings(db: LibraryDb, settings: LibrarySettings): void {
  db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
  ).run(MODELS_KEY, JSON.stringify(settings));
}

export function listRules(db: LibraryDb): LibraryRule[] {
  return db
    .prepare(
      `SELECT id, text, created_at AS createdAt, updated_at AS updatedAt
      FROM rules ORDER BY created_at, rowid`,
    )
    .all() as unknown as LibraryRule[];
}

export function addRule(db: LibraryDb, text: string, now: number): void {
  const { count } = db.prepare("SELECT COUNT(*) AS count FROM rules").get() as { count: number };
  if (count >= LIBRARY_LIMITS.maxRules)
    throw new LibraryError("invalid-request", String(LIBRARY_LIMITS.maxRules));
  db.prepare("INSERT INTO rules (id, text, created_at, updated_at) VALUES (?, ?, ?, ?)").run(
    randomUUID(),
    text,
    now,
    now,
  );
}

export function updateRule(db: LibraryDb, id: string, text: string, now: number): void {
  const updated = db
    .prepare("UPDATE rules SET text = ?, updated_at = ? WHERE id = ?")
    .run(text, now, id);
  if (updated.changes !== 1) throw new LibraryError("not-found");
}

export function removeRule(db: LibraryDb, id: string): void {
  db.prepare("DELETE FROM rules WHERE id = ?").run(id);
}
