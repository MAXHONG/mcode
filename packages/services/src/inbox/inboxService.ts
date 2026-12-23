import { INBOX_LIMITS, type InboxDraftEdit, InboxError, type InboxItem } from "@mcode/shared";
import type { ConnectorMessaging, MessagingAccount } from "#src/connectors/messages.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import { findAccount } from "./accountState.js";
import type { ChangeNotifier } from "./changeNotifier.js";
import type { IInboxService } from "./contract.js";
import { findConversation, listConversations, setConversationMode } from "./conversationStore.js";
import type { InboxDatabase, InboxDb } from "./database.js";
import { insertDigest, listDigests, readDigest, removeDigest } from "./digestStore.js";
import { beginDraft, discardDraft, saveDraft } from "./draftStore.js";
import { failureFields, toPublicError } from "./failure.js";
import type { InboxHooks } from "./hooks.js";
import {
  conversationEditSchema,
  digestIdSchema,
  digestInputSchema,
  draftEditSchema,
  getItemSchema,
  itemEditSchema,
  listConversationsSchema,
  listDigestsSchema,
  listItemsSchema,
  parseInput,
  resolveSendSchema,
  sendInputSchema,
} from "./inputSchemas.js";
import { type DetailPage, readDetailPage, toDetail } from "./itemDetail.js";
import { listItems } from "./itemList.js";
import { editItem, markSeen, requireItem } from "./itemStore.js";
import { requestTriage } from "./itemTriage.js";
import { enqueue } from "./jobStore.js";
import type { JsonReader } from "./jsonColumns.js";
import { readOverview } from "./overview.js";
import type { RemoteMessages } from "./remoteMessages.js";
import type { MessageSender } from "./sender.js";
import { readSettings } from "./settingsStore.js";

/** 稍后处理最多推到这么久以后；再久，消息已经过了最长的保留期。 */
const MAX_SNOOZE_MS = 90 * 24 * 60 * 60_000;

interface InboxServiceDependencies {
  database: InboxDatabase;
  messaging: ConnectorMessaging;
  remote: RemoteMessages;
  sender: MessageSender;
  hooks: InboxHooks;
  notifier: ChangeNotifier;
  json: JsonReader;
  logger: ServiceLogger;
}

export function createInboxService(deps: InboxServiceDependencies): IInboxService {
  const { database, messaging, remote, sender, hooks, notifier, json, logger } = deps;

  async function run<T>(operation: string, task: () => Promise<T>): Promise<T> {
    try {
      return await task();
    } catch (error) {
      throw toPublicError(error, operation, logger);
    }
  }

  /** 库还不存在就是没有这个事项、会话或摘要。 */
  async function read<T>(task: (db: InboxDb) => T): Promise<T> {
    const result = await database.read((db) => ({ value: task(db) }), null);
    if (!result) throw new InboxError("not-found");
    return result.value;
  }

  /** 改库之后通知界面和队列。task 返回 false 表示其实没有变化。 */
  async function change(task: (db: InboxDb, now: number) => boolean | void): Promise<void> {
    const changed = await database.write((db) => task(db, Date.now()) !== false, null);
    if (changed === null) throw new InboxError("not-found");
    if (!changed) return;
    notifier.changed();
    hooks.jobsQueued();
  }

  /** 连接器读不出来时照样能看本机的内容，只是暂时不能发送。 */
  async function accountOf(accountId: string): Promise<MessagingAccount | null> {
    try {
      return await findAccount(messaging, accountId);
    } catch (error) {
      logger.warn(undefined, "inbox account unavailable", {
        account: accountId,
        ...failureFields(error),
      });
      return null;
    }
  }

  async function detail(itemId: string, before?: string): Promise<InboxItem> {
    const readPage = () => read((db) => readDetailPage(db, itemId, before, Date.now()));
    let page: DetailPage = await readPage();
    const account = await accountOf(page.accountId);
    const onPlatform = () =>
      remote.mayHaveEarlier(account, page.scope, page.oldest, page.keptSince);
    const missing = INBOX_LIMITS.pageSize - page.messages.length;
    if (before !== undefined && account && missing > 0 && onPlatform()) {
      const loaded = await remote
        .loadEarlier(account, page.scope, missing)
        .catch((error: unknown) => {
          // 本机还有几条可以先看；一条都没有时要说明为什么读不到。
          if (page.messages.length === 0) throw error;
          logger.warn(undefined, "inbox history unavailable", {
            item: itemId,
            ...failureFields(error),
          });
          return false;
        });
      if (loaded) page = await readPage();
    }
    const hasEarlier = page.hasEarlier || onPlatform();
    return read((db) => toDetail(db, page, { account, hasEarlier, json, now: Date.now() }));
  }

  async function editDraft(edit: InboxDraftEdit): Promise<void> {
    await change((db, now) => {
      const item = requireItem(db, edit.itemId);
      if (edit.kind === "save") return saveDraft(db, item, edit, now);
      if (edit.kind === "discard") return discardDraft(db, item.id, edit.draftId);
      if (!readSettings(db).model) throw new InboxError("model-not-selected");
      beginDraft(db, item, { instruction: edit.instruction, automatic: false }, now);
      enqueue(db, { kind: "draft", targetId: item.id }, now);
    });
  }

  return {
    getOverview: () => run("get-overview", () => readOverview(database, messaging)),

    listItems: (input) =>
      run("list-items", () => {
        const query = parseInput(listItemsSchema, input);
        messaging.watching();
        return database.read((db) => listItems(db, query, json, Date.now()), {
          items: [],
          total: 0,
        });
      }),

    getItem: (input) =>
      run("get-item", async () => {
        const { itemId, before } = parseInput(getItemSchema, input);
        messaging.watching();
        if (before !== undefined) return detail(itemId, before);
        // 先看有没有要改的：界面收到广播会重新读，每次都写库会没完没了。
        const unseen = await read((db) => requireItem(db, itemId).seen_at === null);
        if (unseen && (await database.write((db) => markSeen(db, itemId, Date.now()), false)))
          notifier.changed();
        void remote.check(itemId);
        return detail(itemId);
      }),

    editItem: (input) =>
      run("edit-item", async () => {
        const edit = parseInput(itemEditSchema, input);
        if (edit.kind === "snooze") {
          const wait = edit.until - Date.now();
          if (wait <= 0 || wait > MAX_SNOOZE_MS) throw new InboxError("invalid-request");
        }
        await change((db, now) => {
          const changed = editItem(db, edit, now);
          // 处理完的事项不整理，重新打开时补上。
          const reopened = edit.kind === "status" && edit.status === "open";
          if (reopened && requireItem(db, edit.itemId).triage !== "done")
            requestTriage(db, edit.itemId, hooks, now);
          return changed;
        });
      }),

    editDraft: (input) =>
      run("edit-draft", async () => {
        const edit = parseInput(draftEditSchema, input);
        await editDraft(edit);
        return detail(edit.itemId);
      }),

    confirmSend: (input) =>
      run("confirm-send", async () => sender.confirm(parseInput(sendInputSchema, input))),
    resolveSend: (input) =>
      run("resolve-send", async () => sender.resolve(parseInput(resolveSendSchema, input))),

    listConversations: (input) =>
      run("list-conversations", async () => {
        const query = parseInput(listConversationsSchema, input);
        return database.read((db) => listConversations(db, query), { items: [], total: 0 });
      }),

    editConversation: (input) =>
      run("edit-conversation", async () => {
        const { conversationId, mode } = parseInput(conversationEditSchema, input);
        await change((db, now) => setConversationMode(db, conversationId, mode, now));
      }),

    createDigest: (input) =>
      run("create-digest", async () => {
        const { conversationId, from, to } = parseInput(digestInputSchema, input);
        let digestId = "";
        await change((db, now) => {
          if (!findConversation(db, conversationId)) throw new InboxError("not-found");
          if (!readSettings(db).model) throw new InboxError("model-not-selected");
          digestId = insertDigest(db, { conversationId, from, to, kind: "manual" }, now);
          enqueue(db, { kind: "digest", targetId: digestId }, now);
        });
        return read((db) => {
          const digest = readDigest(db, digestId, json);
          if (!digest) throw new InboxError("not-found");
          return digest;
        });
      }),

    listDigests: (input) =>
      run("list-digests", async () => {
        const query = parseInput(listDigestsSchema, input);
        return database.read((db) => listDigests(db, query, json), []);
      }),

    removeDigest: (input) =>
      run("remove-digest", async () => {
        const { digestId } = parseInput(digestIdSchema, input);
        await change((db) => removeDigest(db, digestId));
      }),
  };
}
