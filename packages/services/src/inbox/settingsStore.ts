import { INBOX_LIMITS, type InboxSettings } from "@mcode/shared";
import { z } from "zod";
import { type InboxDb, statement } from "./database.js";

const SETTINGS_KEY = "settings";

export const DEFAULT_SETTINGS: Readonly<InboxSettings> = {
  model: null,
  autoDraft: true,
  useLibrary: false,
  dailyDigest: true,
  retentionDays: 30,
  dailyRequestLimit: 300,
  agentChats: false,
};

const model = z.strictObject({ providerId: z.string().min(1), modelId: z.string().min(1) });

/** 界面传来的和库里存的用同一套规则。 */
export const settingsFields = {
  model: model.nullable(),
  autoDraft: z.boolean(),
  useLibrary: z.boolean(),
  dailyDigest: z.boolean(),
  retentionDays: z.union([z.literal(7), z.literal(30), z.literal(90)]),
  dailyRequestLimit: z.int().min(INBOX_LIMITS.minDailyRequests).max(INBOX_LIMITS.maxDailyRequests),
  agentChats: z.boolean(),
};

/** 读不懂的项按默认值；模型读不懂就是没有指定，宁可停下来，也不把消息发给不确定的模型。 */
const storedSettings: z.ZodType<InboxSettings> = z.object({
  model: settingsFields.model.catch(DEFAULT_SETTINGS.model),
  autoDraft: settingsFields.autoDraft.catch(DEFAULT_SETTINGS.autoDraft),
  useLibrary: settingsFields.useLibrary.catch(DEFAULT_SETTINGS.useLibrary),
  dailyDigest: settingsFields.dailyDigest.catch(DEFAULT_SETTINGS.dailyDigest),
  retentionDays: settingsFields.retentionDays.catch(DEFAULT_SETTINGS.retentionDays),
  dailyRequestLimit: settingsFields.dailyRequestLimit.catch(DEFAULT_SETTINGS.dailyRequestLimit),
  agentChats: settingsFields.agentChats.catch(DEFAULT_SETTINGS.agentChats),
});

export function readSettings(db: InboxDb): InboxSettings {
  const value = readValue(db, SETTINGS_KEY);
  return storedSettings.safeParse(value).data ?? { ...DEFAULT_SETTINGS };
}

export function writeSettings(db: InboxDb, settings: InboxSettings): void {
  writeValue(db, SETTINGS_KEY, settings);
}

/** 别的零散状态也放在这张表里，例如上次清理的时间。不是 JSON 时当作没有。 */
export function readValue(db: InboxDb, key: string): unknown {
  const row = statement(db, "SELECT value FROM settings WHERE key = ?").get(key) as
    | { value: string }
    | undefined;
  try {
    return row ? JSON.parse(row.value) : undefined;
  } catch {
    return undefined;
  }
}

export function writeValue(db: InboxDb, key: string, value: unknown): void {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
  ).run(key, JSON.stringify(value));
}
