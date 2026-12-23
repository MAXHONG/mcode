import { randomUUID } from "node:crypto";
import {
  LIBRARY_LIMITS,
  LibraryError,
  type LibraryRule,
  type LibrarySettings,
} from "@mcode/shared";
import { z } from "zod";
import type { LibraryDb } from "./database.js";
import { settingsSchema } from "./inputSchemas.js";

const MODELS_KEY = "models";
const AUTOMATIC_READS_KEY = "automatic-reads";
const automaticReadsSchema = z.object({ day: z.string(), count: z.int().min(0) });

/** 读不懂的设置按未指定模型处理：宁可停下来，也不把资料发给不确定的模型。 */
export function readSettings(db: LibraryDb): LibrarySettings {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(MODELS_KEY) as
    | { value: string }
    | undefined;
  const parsed = row ? settingsSchema.safeParse(JSON.parse(row.value)) : null;
  return parsed?.success ? parsed.data : { readerModel: null, answerModel: null };
}

export function writeSettings(db: LibraryDb, settings: LibrarySettings): void {
  writeSetting(db, MODELS_KEY, settings);
}

/** 这一天自动整理了几篇。单独记数：按文档数的话，移除来源再加回来又会从零开始。 */
export function readAutomaticReads(db: LibraryDb, day: string): number {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(AUTOMATIC_READS_KEY) as
    | { value: string }
    | undefined;
  const saved = row ? automaticReadsSchema.safeParse(JSON.parse(row.value)).data : undefined;
  return saved?.day === day ? saved.count : 0;
}

export function writeAutomaticReads(db: LibraryDb, day: string, count: number): void {
  writeSetting(db, AUTOMATIC_READS_KEY, { day, count });
}

function writeSetting(db: LibraryDb, key: string, value: unknown): void {
  db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
  ).run(key, JSON.stringify(value));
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
