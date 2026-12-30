import { type ConnectorDescriptor, ConnectorError, LibraryError } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { LibraryRemote, RemoteDocumentRef, RemoteScope } from "#src/library/remote.js";
import { eachUntilAborted, untilAborted } from "./abort.js";
import type { AccountSessions } from "./accountSessions.js";
import type { AccountRow, SyncRequest } from "./accountStore.js";
import type { ConnectorDocumentCheck } from "./driver.js";
import { ACCOUNT_ISSUES, failureFields, toConnectorError } from "./failure.js";
import { toSourceIssue } from "./libraryIssues.js";

const MAX_BATCH = 200;

/** 只影响这个来源，但过一会儿可能就好了。 */
const TRANSIENT_ISSUES: ReadonlySet<ConnectorError["code"]> = new Set([
  "platform-failed",
  "connector-failed",
]);
/** 整个来源被删除或收回了权限：一篇也列不到时，里面的文档同样要逐篇核实。 */
const SOURCE_GONE: ReadonlySet<ConnectorError["code"]> = new Set([
  "source-not-found",
  "document-forbidden",
]);

export interface DocumentSyncDependencies {
  library: LibraryRemote;
  sessions: AccountSessions;
  logger: ServiceLogger;
}

export interface DocumentSyncInput {
  account: AccountRow;
  descriptor: ConnectorDescriptor;
  request: SyncRequest;
  signal: AbortSignal;
  /** 核对租约；失效时抛错。每次写资料库之前都要调用。 */
  confirm(): Promise<void>;
  /** 后台同步的次数用完时抛 quota-exceeded。 */
  assertWithinBudget(): Promise<void>;
  onSource(sourceId: string): Promise<void>;
}

export interface DocumentSyncResult {
  /** 整个账号停下来的原因。 */
  issue: ConnectorError | null;
  /** 有来源暂时没列成，要早一点再试。 */
  retrySoon: boolean;
}

/** 把一个账号的来源逐个列一遍，登记到资料库。 */
export async function syncDocuments(
  deps: DocumentSyncDependencies,
  input: DocumentSyncInput,
): Promise<DocumentSyncResult> {
  const { account, signal } = input;
  const scopes = await deps.library.listScopes({
    connector: account.connector_id,
    accountId: account.id,
  });
  let retrySoon = false;
  for (const scope of scopes) {
    if (input.request === "new" && scope.syncedAt !== null) continue;
    signal.throwIfAborted();
    await input.onSource(scope.id);
    const failure = await syncSource(deps, input, scope);
    if (!failure) continue;
    if (ACCOUNT_ISSUES.has(failure.code)) return { issue: failure, retrySoon };
    retrySoon ||= TRANSIENT_ISSUES.has(failure.code);
  }
  return { issue: null, retrySoon };
}

/** 返回没有列完的原因。中止时直接抛出，不再写任何东西：租约可能已经归别的进程。 */
async function syncSource(
  deps: DocumentSyncDependencies,
  input: DocumentSyncInput,
  scope: RemoteScope,
): Promise<ConnectorError | null> {
  const { library, sessions, logger } = deps;
  const { account, signal } = input;
  const startedAt = Date.now();
  let listed = 0;
  let skipped = 0;
  let failure: ConnectorError | null = null;
  try {
    await input.confirm();
    const { generation } = await library.beginSync(scope.id);
    try {
      await sessions.documents(account.id, async (documents) => {
        const batches = documents.list({ remoteId: scope.remoteId }, signal);
        for await (const batch of eachUntilAborted(batches, signal)) {
          await input.confirm();
          for (let from = 0; from < batch.length; from += MAX_BATCH) {
            const items = batch.slice(from, from + MAX_BATCH);
            const { invalid } = await library.syncDocuments({
              scopeId: scope.id,
              generation,
              items,
            });
            listed += items.length;
            skipped += invalid;
          }
          await input.assertWithinBudget();
        }
      });
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (isReplaced(error)) throw error;
      // 资料库不认这一批：是这个来源给出的内容有问题，别的来源照常列。
      const rejected = error instanceof LibraryError && error.code === "invalid-request";
      if (error instanceof LibraryError && !rejected) throw error;
      failure = rejected
        ? new ConnectorError("platform-changed")
        : toConnectorError(error, "list-documents", logger);
    }
    await input.confirm();
    // 列到一半才说没有权限的不算列完：没见到的那些多半还在，不能当成移走了。
    const gone = failure !== null && listed === 0 && SOURCE_GONE.has(failure.code);
    const { unseen } = await library.finishSync({
      scopeId: scope.id,
      generation,
      // 只能搜索的平台列不全，没见到不代表不在了。
      complete:
        (!failure || gone) && input.descriptor.capabilities.documents?.listing === "complete",
      ...(failure ? { issue: toSourceIssue(failure) } : {}),
    });
    failure = (await verifyUnseen(deps, input, unseen)) ?? failure;
  } catch (error) {
    if (signal.aborted) throw signal.reason;
    if (isReplaced(error)) throw error;
    // 用户刚停止同步这个来源，或别的进程重新开始列：这一次作废，不算失败。
    const superseded =
      error instanceof LibraryError && (error.code === "conflict" || error.code === "not-found");
    if (superseded) return null;
    failure = toConnectorError(error, "sync-source", logger);
  }
  logger.info(undefined, "connector source synced", {
    connector: account.connector_id,
    account: account.id,
    source: scope.id,
    documents: listed,
    skipped,
    elapsedMs: Date.now() - startedAt,
    ...(failure ? failureFields(failure) : {}),
  });
  return failure;
}

/**
 * 刚重新登录或补了授权，用旧凭证的会话关掉了。账号已经安排了新的一次，这一次直接作废，不写成来源的问题；
 * 退出登录的也一样。
 */
function isReplaced(error: unknown): boolean {
  return error instanceof ConnectorError && error.code === "interrupted";
}

/** 列完以后仍没见到的逐篇核实。核实不了的等下一轮，不影响这次的结果。 */
async function verifyUnseen(
  deps: DocumentSyncDependencies,
  input: DocumentSyncInput,
  unseen: readonly RemoteDocumentRef[],
): Promise<ConnectorError | null> {
  const { library, sessions, logger } = deps;
  const { account, signal } = input;
  for (let from = 0; from < unseen.length; from += MAX_BATCH) {
    const chunk = unseen.slice(from, from + MAX_BATCH);
    let checks: ConnectorDocumentCheck[];
    try {
      await input.assertWithinBudget();
      checks = await sessions.documents(account.id, (documents) =>
        untilAborted(
          documents.verify(
            chunk.map(({ remoteId, remoteType }) => ({ remoteId, remoteType })),
            signal,
          ),
          signal,
        ),
      );
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (isReplaced(error)) throw error;
      const failure = toConnectorError(error, "verify-documents", logger);
      logger.warn(undefined, "connector documents not verified", {
        account: account.id,
        documents: unseen.length - from,
        ...failureFields(failure),
      });
      return ACCOUNT_ISSUES.has(failure.code) ? failure : null;
    }
    await input.confirm();
    const byId = new Map(chunk.map((ref) => [ref.remoteId, ref]));
    await library.reportDocuments(
      checks.flatMap((check) => {
        const ref = byId.get(check.remoteId);
        return ref ? [{ ...ref, ...checkedState(check) }] : [];
      }),
    );
  }
  return null;
}

function checkedState(
  check: ConnectorDocumentCheck,
): Omit<Parameters<LibraryRemote["reportDocuments"]>[0][number], keyof RemoteDocumentRef> {
  if (check.state === "removed") return { state: "removed" };
  if (check.restricted) return { state: "no-access", issue: "source-restricted" };
  if (check.state === "no-access") return { state: "no-access", issue: "source-forbidden" };
  return { state: "present" };
}
