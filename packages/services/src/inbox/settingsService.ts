import { InboxError, type InboxSettings } from "@mcode/shared";
import type { ConnectorMessaging } from "#src/connectors/messages.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { ChangeNotifier } from "./changeNotifier.js";
import type { InboxDatabase } from "./database.js";
import { toPublicError } from "./failure.js";
import type { InboxHooks } from "./hooks.js";
import { parseInput, settingsEditSchema } from "./inputSchemas.js";
import { readOverview } from "./overview.js";
import type { RetentionCleaner } from "./retention.js";
import type { IInboxSettingsService } from "./settingsContract.js";
import { readSettings, writeSettings } from "./settingsStore.js";

interface SettingsServiceDependencies {
  database: InboxDatabase;
  messaging: ConnectorMessaging;
  rules: Pick<IInboxSettingsService, "listRules" | "editRule">;
  cleaner: Pick<RetentionCleaner, "cleanNow">;
  hooks: InboxHooks;
  notifier: ChangeNotifier;
  logger: ServiceLogger;
}

export function createSettingsService(deps: SettingsServiceDependencies): IInboxSettingsService {
  const { database, messaging, rules, cleaner, hooks, notifier, logger } = deps;

  async function save(edit: Partial<InboxSettings>): Promise<void> {
    // 没有授权消息的账号时没有收件箱，也就没有地方可以保存。
    if ((await messaging.accounts()).length === 0) throw new InboxError("conflict");
    const given = Object.entries(edit).filter(([, value]) => value !== undefined);
    const { before, after } = await database.create((db) => {
      const previous = readSettings(db);
      const next: InboxSettings = { ...previous, ...Object.fromEntries(given) };
      writeSettings(db, next);
      hooks.settingsChanged(db, previous, next, Date.now());
      return { before: previous, after: next };
    });
    hooks.settingsSaved(after);
    hooks.jobsQueued();
    if (after.retentionDays < before.retentionDays) cleaner.cleanNow();
    notifier.changed();
  }

  return {
    ...rules,
    async saveSettings(input) {
      try {
        await save(parseInput(settingsEditSchema, input));
        return await readOverview(database, messaging);
      } catch (error) {
        throw toPublicError(error, "save-settings", logger);
      }
    },
  };
}
