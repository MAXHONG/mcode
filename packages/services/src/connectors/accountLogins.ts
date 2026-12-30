import { setTimeout as delay } from "node:timers/promises";
import {
  ConnectorError,
  type ConnectorFeature,
  type ConnectorInitialSources,
  type ConnectorIssue,
  type ConnectorLogin,
  type ConnectorLoginInput,
  type ConnectorLoginSubmission,
} from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { AccountDirectories } from "./accountDirectories.js";
import type { AccountSessions } from "./accountSessions.js";
import {
  type AccountRow,
  completeSignIn,
  endAccount,
  getAccount,
  hasEnded,
  identityDigest,
  markCredentialStored,
  recordMessagesBlocked,
  requireAccount,
  resolveAccount,
  setSourcesPending,
} from "./accountStore.js";
import type { ConnectorRegistry } from "./connectorRegistry.js";
import type { CredentialVault } from "./credentialVault.js";
import type { ConnectorsDatabase } from "./database.js";
import type {
  ConnectorContext,
  ConnectorDriver,
  ConnectorSecrets,
  ConnectorSignInRequest,
  ConnectorSignInResult,
} from "./driver.js";
import { driverLogger, failureFields, toConnectorError } from "./failure.js";
import { canReceive, isChosen, isGranted, listingGrants, omitsRequired } from "./grants.js";
import type { ChooseInitialSources } from "./initialSources.js";
import { LoginFlow } from "./loginFlow.js";

interface AccountLoginsDependencies {
  registry: ConnectorRegistry;
  database: ConnectorsDatabase;
  vault: CredentialVault;
  sessions: AccountSessions;
  directories: AccountDirectories;
  /** 登录时还没有账号，这里的请求不计入本月次数。 */
  context: Pick<ConnectorContext, "fetch" | "now" | "appVersion" | "proxyEnvironment">;
  stepMs: number;
  minuteMs: number;
  logger: ServiceLogger;
  onChanged(): void;
  onSignedIn(account: { connector: string; accountId: string }): Promise<void>;
  chooseSources: ChooseInitialSources;
  signOut(row: AccountRow): Promise<void>;
}

interface StoredSignIn {
  accountId: string;
  /** 存下以后账号的 credential_revision。 */
  revision: number;
  granted: ReadonlySet<string>;
  unverified: boolean;
  /** 这次登录以前，从来没有选过同步文档。 */
  firstDocuments: boolean;
}

/** 一次登录里已经存下来的部分。分几步授权的，每存一步更新一次。 */
interface SignInProgress {
  stored: StoredSignIn | null;
  /** 正在存的一步。 */
  saving: Promise<void> | null;
  /** 存过还不能用、留给下次的凭证。 */
  kept: boolean;
}

/** 登录成了时，还要告诉用户的。 */
interface SignInOutcome {
  issue: ConnectorIssue | null;
  note: string | null;
}

const MESSAGING: readonly ConnectorFeature[] = ["messages", "send"];

/** 登录失败或取消后，最多等驱动这么久把它启动的工具停下，再删除临时目录。 */
const SETTLE_MS = 5_000;
/** 退出程序时等不了那么久；没删成的以后由 SyncCoordinator 清理。 */
const CLOSING_SETTLE_MS = 200;
const CLOSE_MS = 500;

const CHOOSING_SOURCES = {
  text: { "zh-CN": "正在选择要同步的知识库", "en-US": "Choosing what to sync" },
  ratio: null,
};

/** 进行中的和刚结束的登录。同一个连接器只保留最近一次，数量因此不会超过连接器个数。 */
export class AccountLogins {
  private readonly flows = new Map<string, LoginFlow>();
  private readonly running = new Set<Promise<void>>();
  private readonly closing = new AbortController();

  constructor(private readonly deps: AccountLoginsDependencies) {}

  list(): ConnectorLogin[] {
    return [...this.flows.values()].map((flow) => flow.view());
  }

  async begin(input: ConnectorLoginInput): Promise<ConnectorLogin> {
    const { database, registry, vault } = this.deps;
    const driver = registry.drivers.get(input.connectorId);
    if (!driver)
      throw new ConnectorError(
        registry.descriptors.has(input.connectorId) ? "connector-disabled" : "not-found",
      );
    const offered = new Set(driver.descriptor.grants.map((grant) => grant.id));
    if (input.grants.some((grant) => !offered.has(grant)))
      throw new ConnectorError("invalid-request");
    const { accountId } = input;
    const row =
      accountId === null
        ? null
        : await database.read((db) => requireAccount(db, accountId), undefined);
    if (row === undefined || (row && row.connector_id !== input.connectorId))
      throw new ConnectorError("not-found");
    // 退出登录的账号还记得原来的授权，但凭证已经删了，不能算还拿着。
    const held = row && !hasEnded(row) ? row : null;
    if (omitsRequired(driver.descriptor, input.grants, held))
      throw new ConnectorError("invalid-request");
    await vault.assertUsable();
    const current = await (accountId === null
      ? this.takeKept(input.connectorId)
      : vault.readForSignIn(accountId));
    this.closing.signal.throwIfAborted();

    for (const flow of this.flows.values())
      if (flow.connectorId === input.connectorId) this.drop(flow);
    const flow = new LoginFlow({
      ...input,
      loginHosts: driver.descriptor.loginHosts,
      stepMs: this.deps.stepMs,
      onChanged: this.deps.onChanged,
    });
    this.flows.set(flow.id, flow);
    const running = this.run(flow, driver, input, current).finally(() =>
      this.running.delete(running),
    );
    this.running.add(running);
    this.deps.onChanged();
    return flow.view();
  }

  submit(input: ConnectorLoginSubmission): void {
    const flow = this.flows.get(input.loginId);
    if (!flow) throw new ConnectorError("not-found");
    if (input.kind === "callback") flow.submitAddress(input.url);
    else if (input.kind === "form") flow.submitForm(input.values);
    else flow.submitConsent();
  }

  dismiss(loginId: string): void {
    const flow = this.flows.get(loginId);
    if (!flow) return;
    this.drop(flow);
    this.deps.onChanged();
  }

  /** 全部作废。返回时临时目录多半已经删掉。 */
  async close(): Promise<void> {
    this.closing.abort(new ConnectorError("interrupted"));
    for (const flow of this.flows.values()) this.drop(flow);
    await Promise.race([Promise.all(this.running), delay(CLOSE_MS, undefined, { ref: false })]);
  }

  private drop(flow: LoginFlow): void {
    this.flows.delete(flow.id);
    flow.cancel();
  }

  private async run(
    flow: LoginFlow,
    driver: ConnectorDriver,
    input: ConnectorLoginInput,
    current: ConnectorSecrets | null,
  ): Promise<void> {
    const { logger, context, directories, minuteMs } = this.deps;
    const scope = {
      connector: input.connectorId,
      ...(input.accountId ? { account: input.accountId } : {}),
    };
    const startedAt = Date.now();
    const directory = directories.pending(flow.id);
    const inUse = setInterval(() => void directories.touch(directory), minuteMs);
    inUse.unref();
    const progress: SignInProgress = { stored: null, saving: null, kept: false };
    let signingIn: Promise<ConnectorSignInResult> | null = null;
    let outcome: SignInOutcome = { issue: null, note: null };
    let failure: ConnectorError | null = null;
    try {
      const result = await flow.run((prompter) => {
        const request = this.requestFor(flow, driver, input, current, progress);
        signingIn = driver.signIn(request, prompter, {
          ...context,
          logger: driverLogger(logger, scope),
          signal: flow.signal,
          directory,
          toolsDirectory: directories.tools,
        });
        return signingIn;
      });
      const { accountId, revision } = await this.store(driver, input, result, progress, directory);
      await this.deps.sessions.closeBefore(accountId, revision);
      outcome = { issue: result.issue ?? null, note: result.note };
    } catch (error) {
      failure = toConnectorError(error, "sign-in", logger);
      outcome = { issue: failure.toIssue(), note: null };
      // 取消时可能正在存刚同意的一项，等它有了结果，才知道算不算连上了。
      await Promise.allSettled([progress.saving]);
    }
    if (outcome.issue?.code === "blocked-by-admin")
      await this.noteMessagesBlocked(driver, input, progress.stored, outcome.issue);
    try {
      if (!progress.stored) throw failure ?? new ConnectorError("internal");
      await this.settle(flow, driver, input, progress, progress.stored, outcome);
      logger.info(undefined, "connector signed in", {
        connector: input.connectorId,
        account: progress.stored.accountId,
        granted: progress.stored.granted.size,
        ...(failure ? { code: failure.code } : {}),
        elapsedMs: Date.now() - startedAt,
      });
    } catch (error) {
      const ended = toConnectorError(error, "sign-in", logger);
      flow.finish({ kind: "failed", issue: ended.toIssue() });
      logger.info(undefined, "connector sign-in ended", {
        ...scope,
        code: ended.code,
        ...(ended.traceId ? { traceId: ended.traceId } : {}),
        elapsedMs: Date.now() - startedAt,
      });
    }
    if (failure) {
      // 界面已经有结果了；驱动可能还在停它启动的工具，过早删除会被它又写回来。
      const settleMs = this.closing.signal.aborted ? CLOSING_SETTLE_MS : SETTLE_MS;
      await Promise.race([
        Promise.allSettled([signingIn]),
        delay(settleMs, undefined, { ref: false }),
      ]);
      await directories.discard(directory);
    }
    clearInterval(inUse);
  }

  private requestFor(
    flow: LoginFlow,
    driver: ConnectorDriver,
    input: ConnectorLoginInput,
    current: ConnectorSecrets | null,
    progress: SignInProgress,
  ): ConnectorSignInRequest {
    const { sessions } = this.deps;
    const save = async (result: ConnectorSignInResult) => {
      const { accountId, revision } = await this.store(driver, input, result, progress, null);
      flow.markConnected();
      // 开着的会话拿的是旧令牌，会把刚拿到的授权报成失效。
      await sessions.closeBefore(accountId, revision);
    };
    return {
      grants: input.grants,
      current,
      secrets: input.accountId === null ? null : sessions.secretsForSignIn(input.accountId),
      save: async (result) => {
        flow.signal.throwIfAborted();
        progress.saving = save(result);
        try {
          await progress.saving;
        } catch (error) {
          // 换了人、凭证存不了：后面几步都没有意义，驱动接住了错误也要结束。
          flow.abort(error);
          throw error;
        }
      },
      keep: async (secrets) => {
        if (input.accountId !== null) return;
        progress.kept = true;
        await this.deps.vault.merge(keptId(input.connectorId), secrets);
      },
    };
  }

  /**
   * 存下一步或最后的结果。先认账号，再换目录、存凭证，最后才算登录：任何一步失败，原来的账号和目录都
   * 不受影响。directory 只有最后一次才给。
   */
  private async store(
    driver: ConnectorDriver,
    input: ConnectorLoginInput,
    result: ConnectorSignInResult,
    progress: SignInProgress,
    directory: string | null,
  ): Promise<StoredSignIn> {
    const { database, registry, vault, sessions, directories } = this.deps;
    const { descriptor } = driver;
    const { connectorId } = input;
    const { stored } = progress;
    // 登录期间插件停用或卸载了：不留下没人能用、也没人会清理的凭证。
    if (!registry.drivers.has(connectorId)) throw new ConnectorError("connector-disabled");
    const { key } = result.identity;
    const digest = key === null ? null : identityDigest(connectorId, key);
    const { accountId, isNew, firstDocuments } = await database.create((db) => {
      const now = Date.now();
      // 后面几步都归第一步认出来的那个账号。
      const known = stored?.accountId ?? input.accountId;
      const id = resolveAccount(db, { connectorId, accountId: known, digest }, now);
      const row = getAccount(db, id);
      if (!row) throw new ConnectorError("interrupted");
      // 登录到一半，用户移除了这个账号，或者存过一步之后又退出了，都不能让它活过来。
      if (stored ? hasEnded(row) : known !== null && row.state === "removed")
        throw new ConnectorError("interrupted");
      markCredentialStored(db, id, now);
      return {
        accountId: id,
        isNew: row.state === "removed",
        firstDocuments: stored?.firstDocuments ?? !isChosen(descriptor, row, "documents"),
      };
    });
    const offered = new Set(descriptor.grants.map((grant) => grant.id));
    const login = {
      digest,
      identity: result.identity,
      requested: input.grants,
      grants: result.grants.filter((grant) => offered.has(grant.id)),
      messages: messagingGrants(descriptor, input.grants).length > 0,
    };
    const asksListing = listingGrants(descriptor).some((id) => input.grants.includes(id));
    let revision = 0;
    const commit = async () => {
      await vault.merge(accountId, result.secrets);
      revision = await database.create((db) => {
        // 和登录一起记下：后面几步没做完就退出程序的，以后接着授权时照样替他选知识库。
        if (!stored && firstDocuments && asksListing) setSourcesPending(db, accountId, true);
        return completeSignIn(db, accountId, login, Date.now());
      });
    };
    if (directory && (await directories.isUsed(directory)))
      await sessions.replacing(accountId, () => directories.adopt(directory, accountId, commit));
    else await commit();
    if (await registry.isGone(connectorId)) {
      await this.undo(accountId, isNew);
      throw new ConnectorError("connector-disabled");
    }
    const granted = login.grants.filter((grant) => grant.state === "granted");
    progress.stored = {
      accountId,
      revision,
      firstDocuments,
      granted: new Set(granted.map((grant) => grant.id)),
      // 驱动说不用核对的听它的，例如只在本机同意、没有重新登录。
      unverified: result.unverified ?? (input.accountId !== null && key === null),
    };
    return progress.stored;
  }

  /**
   * 收消息被管理员拦下：原因记到账号上，重启后收件箱里还看得到。文档的授权也可能被拦下，那次没有轮到
   * 消息的不算；本来就在收的不受影响。
   */
  private async noteMessagesBlocked(
    { descriptor }: ConnectorDriver,
    input: ConnectorLoginInput,
    stored: StoredSignIn | null,
    issue: ConnectorIssue,
  ): Promise<void> {
    const { database, logger } = this.deps;
    const accountId = stored?.accountId ?? input.accountId;
    const messages = messagingGrants(descriptor, input.grants);
    const attempted = stored !== null || messages.length === input.grants.length;
    if (!accountId || messages.length === 0 || !attempted) return;
    try {
      await database.write((db) => {
        const row = getAccount(db, accountId);
        if (row && !canReceive(descriptor, row))
          recordMessagesBlocked(db, accountId, messages, issue, Date.now());
      }, undefined);
    } catch (error) {
      logger.warn(undefined, "connector messages issue not saved", failureFields(error));
    }
  }

  /** 存下来的就算连上了，哪怕后面几步没有做完。 */
  private async settle(
    flow: LoginFlow,
    driver: ConnectorDriver,
    input: ConnectorLoginInput,
    { kept }: SignInProgress,
    stored: StoredSignIn,
    outcome: SignInOutcome,
  ): Promise<void> {
    const { accountId, granted, unverified } = stored;
    const { database, registry } = this.deps;
    const row = await database.read((db) => getAccount(db, accountId), null);
    // 存过一步之后插件卸载了：账号由 SyncCoordinator 退出登录，可能还没有轮到，这里不能说成已经连上。
    if (!row || hasEnded(row) || registry.isUninstalled(input.connectorId))
      throw new ConnectorError(
        registry.drivers.has(input.connectorId) ? "interrupted" : "connector-disabled",
      );
    const missingGrants = input.grants.filter((grant) => !granted.has(grant));
    const missing = missingGrants.length;
    flow.report(missing > 0 ? { kind: "partial", missing } : { kind: "connected" });
    const account = { connector: input.connectorId, accountId };
    await this.deps.onSignedIn(account);
    if (kept) await this.forgetKept(input.connectorId);
    // 第一次登录停在半路，后来才补上“列出知识库”的，也替他选；用户自己动过来源的不算，见 sources_pending。
    const listed =
      row.sources_pending === 1 && listingGrants(driver.descriptor).some((id) => granted.has(id));
    const chooses =
      (stored.firstDocuments || listed) &&
      driver.descriptor.grants.some((grant) => grant.initial) &&
      isGranted(driver.descriptor, row, "documents");
    const sources = chooses ? await this.chooseSources(flow, account, unverified) : null;
    if (listed && !this.closing.signal.aborted)
      await this.deps.database.write((db) => setSourcesPending(db, accountId, false), undefined);
    flow.finish({
      kind: "succeeded",
      accountId,
      missingGrants,
      ...outcome,
      unverified,
      ...(sources ? { sources } : {}),
    });
  }

  /** 选不成不影响登录：账号已经连上了，用户可以自己选。退出程序时不选。 */
  private async chooseSources(
    flow: LoginFlow,
    account: { connector: string; accountId: string },
    unverified: boolean,
  ): Promise<ConnectorInitialSources | null> {
    const { signal } = this.closing;
    if (signal.aborted) return null;
    flow.settling(CHOOSING_SOURCES);
    try {
      return await this.deps.chooseSources(account, unverified, signal);
    } catch (error) {
      const failure = toConnectorError(error, "choose-sources", this.deps.logger);
      return { added: 0, left: 0, more: true, issue: failure.toIssue() };
    }
  }

  /** 上次没登录完、可以接着用的凭证，只给一次：接着用还是不成的，再来就从头开始。 */
  private async takeKept(connectorId: string): Promise<ConnectorSecrets | null> {
    const { vault } = this.deps;
    const id = keptId(connectorId);
    // 平时没有这一份，不用为它拿锁。
    return (await vault.readForSignIn(id)) && vault.take(id);
  }

  private async forgetKept(connectorId: string): Promise<void> {
    try {
      await this.deps.vault.take(keptId(connectorId));
    } catch (error) {
      this.deps.logger.warn(undefined, "connector draft not deleted", failureFields(error));
    }
  }

  /** 存凭证的时候插件正好卸载了：卸载时的清理看不到还没登录成的账号，在这里补上，不留下凭证。 */
  private async undo(accountId: string, isNew: boolean): Promise<void> {
    const { database, signOut } = this.deps;
    const row = await database.read((db) => getAccount(db, accountId), null);
    if (row && !hasEnded(row)) await signOut(row);
    if (isNew)
      await database.write((db) => endAccount(db, accountId, "removed", Date.now()), undefined);
  }
}

/** 这次申请的里面，收消息和发消息的几项。 */
function messagingGrants(
  { grants }: ConnectorDriver["descriptor"],
  requested: readonly string[],
): string[] {
  return grants
    .filter(({ id, feature }) => requested.includes(id) && MESSAGING.includes(feature))
    .map(({ id }) => id);
}

/** 还不是账号，和账号的凭证存在同一处。 */
function keptId(connectorId: string): string {
  return `draft-${encodeURIComponent(connectorId)}`;
}
