import { ConnectorError } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { AccountSessions, EditingFeature } from "./accountSessions.js";
import { type AccountRow, listAccounts } from "./accountStore.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import type { ConnectorsDatabase } from "./database.js";
import { DocumentQueue } from "./documentQueue.js";
import type {
  ConnectorDocumentReading,
  ConnectorEditing,
  DocumentEditing,
  EditingAccountRef,
} from "./editing.js";
import type { ConnectorDocumentRef, EditApplyResult } from "./editingData.js";
import { failureFields, toConnectorError } from "./failure.js";
import { editingGrant, readingGrants } from "./grants.js";
import { isWebUrl } from "./inputSchemas.js";
import { trustedRetryAt } from "./schedule.js";
import type { ConnectorsTimings } from "./timings.js";

/** 驱动一次请求最多等 30 秒。允许发出之后过了这么多秒还没有结果，就当作不知道有没有写进去。 */
const OUTCOME_SECONDS = 60;
/** 取消或等过了头之后，再给驱动这么多秒断开请求、说明结果；这期间同一篇的下一个写请求也等着。 */
const SETTLE_SECONDS = 5;
/** 平台限流、又没有说等多久时。 */
const RETRY_AFTER_SECONDS = 10;

interface DocumentEditingDependencies {
  registry: ConnectorRegistry;
  database: ConnectorsDatabase;
  sessions: AccountSessions;
  timings: ConnectorsTimings;
  logger: ServiceLogger;
}

type EditingTask<T> = (
  editing: ConnectorEditing,
  signal: AbortSignal,
  account: AccountRow,
) => Promise<T>;

/** 公司文档助手用到的那一面：找到会话、核对授权、排队，分清一次写入有没有发出去。 */
export function createDocumentEditing(deps: DocumentEditingDependencies): DocumentEditing {
  const { registry, database, sessions, logger } = deps;
  const { drivers } = registry;
  const secondMs = deps.timings.minuteMs / 60;
  const queue = new DocumentQueue();

  /** 对外只有 ConnectorError；调用方自己取消的报 interrupted。 */
  function toFailure(error: unknown, operation: string, signal: AbortSignal): ConnectorError {
    if (signal.aborted) return new ConnectorError("interrupted");
    return toConnectorError(error, operation, logger);
  }

  async function run<T>(
    operation: string,
    account: EditingAccountRef,
    feature: EditingFeature,
    signal: AbortSignal,
    task: EditingTask<T>,
  ): Promise<T> {
    try {
      return await sessions.editing(account, feature, signal, task);
    } catch (error) {
      throw toFailure(error, operation, signal);
    }
  }

  /** 只交出读的那几个方法。驱动的错误在这里换好，才分得清哪些是调用方自己抛的。 */
  function readingOf(editing: ConnectorEditing): ConnectorDocumentReading {
    const call = async <T>(operation: string, signal: AbortSignal, work: () => Promise<T>) => {
      try {
        return await work();
      } catch (error) {
        throw toFailure(error, operation, signal);
      }
    };
    return {
      locate: (url, signal) => call("locate-document", signal, () => editing.locate(url, signal)),
      inspect: (ref, signal) =>
        call("inspect-document", signal, () => editing.inspect(ref, signal)),
      outline: (ref, signal) => call("read-outline", signal, () => editing.outline(ref, signal)),
      blocks: (ref, cursor, signal) =>
        call("read-blocks", signal, () => editing.blocks(ref, cursor, signal)),
      rows: (ref, input, signal) =>
        call("read-rows", signal, () => editing.rows(ref, input, signal)),
      comments: (ref, input, signal) =>
        call("read-comments", signal, () => editing.comments(ref, input, signal)),
    };
  }

  /** 会改文档的请求，同一篇一个一个来。 */
  async function write<T>(
    account: EditingAccountRef,
    ref: ConnectorDocumentRef,
    grant: EditingFeature,
    signal: AbortSignal,
    task: EditingTask<T>,
  ): Promise<T> {
    const leave = await queue.enter(`${account.connector}\0${ref.remoteId}`, signal);
    try {
      return await sessions.editing(account, grant, signal, task, SETTLE_SECONDS * secondMs);
    } finally {
      leave();
    }
  }

  const apply: DocumentEditing["apply"] = async (account, ref, step, permitted, signal) => {
    /** 允许发出之后就不能说“没有发出”，除非驱动自己这么说。 */
    let mayBeSent = false;
    let notSent: ConnectorError | null = null;
    const overdue = new AbortController();
    let timer: NodeJS.Timeout | undefined;

    const send: EditingTask<EditApplyResult> = async (editing, running, row) => {
      const permit = async () => {
        // 换过令牌再来问一次的，上一次已经被平台拒收了。
        mayBeSent = false;
        clearTimeout(timer);
        await sessions.assertEditable(account, step.grant);
        const allowed = await permitted();
        running.throwIfAborted();
        if (!allowed) return false;
        mayBeSent = true;
        timer = setTimeout(() => overdue.abort(), OUTCOME_SECONDS * secondMs);
        return true;
      };
      try {
        const result = await editing.apply(ref, step, permit, running);
        return result.state === "refused" ? await refused(result, row) : result;
      } catch (error) {
        // 会话被关掉时请求也以 interrupted 结束，那时可能已经发出去了。
        const certain = error instanceof ConnectorError && error.code !== "interrupted";
        if (certain && !running.aborted) notSent = error;
        throw error;
      }
    };

    try {
      const limit = AbortSignal.any([signal, overdue.signal]);
      return await write(account, ref, step.grant, limit, send);
    } catch (error) {
      if (!mayBeSent || notSent) throw toFailure(notSent ?? error, "apply-edit", signal);
      logger.warn(undefined, "connector edit outcome unknown", {
        connector: account.connector,
        account: account.accountId,
        ...failureFields(error),
      });
      return { state: "unknown", receipt: null };
    } finally {
      clearTimeout(timer);
    }
  };

  /** 平台拒绝的原因是登录失效时，账号同样过期。等多久由平台说，没有说或说得离谱时由这里定。 */
  async function refused(
    { issue }: Extract<EditApplyResult, { state: "refused" }>,
    row: AccountRow,
  ): Promise<EditApplyResult> {
    await sessions.noteFailure(row, new ConnectorError(issue.code, issue), null);
    if (issue.code !== "rate-limited") return { state: "refused", issue };
    const now = Date.now();
    const retryAt = trustedRetryAt(
      { ...issue, retryAt: issue.retryAt ?? now + RETRY_AFTER_SECONDS * secondMs },
      now,
    );
    return { state: "refused", issue: { ...issue, retryAt } };
  }

  return {
    async accounts() {
      try {
        const rows = await database.read(listAccounts, []);
        return rows.flatMap((row) => {
          const descriptor = drivers.get(row.connector_id)?.descriptor;
          if (!descriptor?.capabilities.documents?.editing || row.state === "removed") return [];
          return [
            {
              connector: row.connector_id,
              accountId: row.id,
              title: descriptor.title,
              signedIn: row.state === "signed-in",
              identified: row.identity_digest !== null,
              documents: editingGrant(descriptor, row, "documents"),
              edit: editingGrant(descriptor, row, "edit"),
              comments: editingGrant(descriptor, row, "comments"),
              reading: readingGrants(descriptor, row),
            },
          ];
        });
      } catch (error) {
        throw toConnectorError(error, "list-editing-accounts", logger);
      }
    },

    recognize(url) {
      if (!isWebUrl(url)) return null;
      for (const [connector, driver] of drivers) {
        const found = driver.recognizeDocument?.(url);
        if (found) return { connector, ...found };
      }
      return null;
    },

    kindOf: (connector, document) => drivers.get(connector)?.editableKind?.(document) ?? null,

    async read(account, signal, task) {
      let own: unknown;
      try {
        return await sessions.editing(account, "documents", signal, async (editing, running) => {
          try {
            return await task(readingOf(editing), running);
          } catch (error) {
            own = error;
            throw error;
          }
        });
      } catch (error) {
        // 驱动的错误在 readingOf 里已经换好；剩下的是调用方自己抛的，原样还给它。
        if (error === own && !signal.aborted) throw error;
        throw toFailure(error, "open-document-account", signal);
      }
    },

    prepare: (account, ref, change, signal) =>
      run("prepare-edit", account, "documents", signal, (editing, running) =>
        editing.prepare(ref, change, running),
      ),

    apply,

    check: (account, ref, step, signal) =>
      run("check-edit", account, "documents", signal, async (editing, running) => {
        const checked = await editing.check(ref, step, running);
        // 对不上就分不清说的是哪一处，不能往账本里记。
        if (checked.places.length !== step.places.length) throw new ConnectorError("internal");
        return checked;
      }),

    prepareUndo: (account, ref, step, signal) =>
      run("prepare-undo", account, "documents", signal, (editing, running) =>
        editing.prepareUndo(ref, step, running),
      ),

    async saveVersion(account, ref, name, signal) {
      try {
        return await write(account, ref, "edit", signal, (editing, running) =>
          editing.saveVersion(ref, name, running),
        );
      } catch (error) {
        throw toFailure(error, "save-version", signal);
      }
    },

    changesSince: (account, ref, versionId, signal) =>
      run("changes-since-version", account, "documents", signal, (editing, running) =>
        editing.changesSince(ref, versionId, running),
      ),

    prepareRestore: (account, ref, versionId, signal) =>
      run("prepare-restore", account, "documents", signal, (editing, running) =>
        editing.prepareRestore(ref, versionId, running),
      ),
  };
}
