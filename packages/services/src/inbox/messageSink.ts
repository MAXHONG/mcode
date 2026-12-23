import type { MessageSink } from "#src/connectors/messages.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { completeRange, readProgress, removeAccountBatch } from "./accountState.js";
import type { ChangeNotifier } from "./changeNotifier.js";
import { ensureAccount, saveConversations } from "./conversationStore.js";
import type { InboxDatabase } from "./database.js";
import { toPublicError } from "./failure.js";
import type { InboxHooks } from "./hooks.js";
import { receiveBatch } from "./receiving.js";

interface MessageSinkDependencies {
  database: InboxDatabase;
  hooks: InboxHooks;
  notifier: ChangeNotifier;
  logger: ServiceLogger;
}

/**
 * 连接器把读到的内容交到这里。第一次有内容时才建库。
 * 失败时抛出只含错误码的错误，连接器会从原来的进度重来。
 */
export function createMessageSink(deps: MessageSinkDependencies): MessageSink {
  const { database, hooks, notifier, logger } = deps;

  async function run<T>(operation: string, task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } catch (error) {
      throw toPublicError(error, operation, logger);
    }
  }

  return {
    progress: (account) =>
      run("progress", () => database.read((db) => readProgress(db, account.accountId), null)),

    saveConversations: (account, conversations) =>
      run("save-conversations", async () => {
        const changed = await database.create((db) => {
          ensureAccount(db, account, Date.now());
          return saveConversations(db, account.accountId, conversations);
        });
        if (changed) notifier.changed();
      }),

    saveMessages: (account, batch) =>
      run("save-messages", async () => {
        const { changed, arrived } = await database.create((db) =>
          receiveBatch(db, account, batch, { hooks, now: Date.now() }),
        );
        if (!changed) return;
        notifier.changed();
        hooks.jobsQueued();
        if (arrived.length > 0) hooks.messagesArrived(account, arrived);
      }),

    completeRange: (account, range, skippedFrom, lastMessageAt) =>
      run("complete-range", async () => {
        const { first } = await database.create((db) => {
          const now = Date.now();
          ensureAccount(db, account, now);
          const complete = { ...range, skippedFrom, lastMessageAt };
          return completeRange(db, account.accountId, complete, now);
        });
        // 平时每次收取都会走到这里，只有界面要多说一句话时才通知。
        if (first || skippedFrom !== null) notifier.changed();
        if (skippedFrom !== null)
          logger.info(undefined, "inbox range skipped", {
            account: account.accountId,
            hours: Math.round((range.from - skippedFrom) / 3_600_000),
          });
        hooks.rangeCompleted(account);
      }),

    removeAccount: (account) =>
      run("remove-account", async () => {
        let removed = false;
        await database.writeInBatches((db) => {
          const more = removeAccountBatch(db, account.accountId);
          removed ||= more;
          return more;
        });
        if (!removed) return;
        logger.info(undefined, "inbox account removed", { account: account.accountId });
        notifier.changed();
      }),

    accountsChanged: () => {
      notifier.changed();
      hooks.accountsChanged();
    },
  };
}
