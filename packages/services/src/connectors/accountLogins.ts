import { setTimeout as delay } from "node:timers/promises";
import {
  ConnectorError,
  type ConnectorLogin,
  type ConnectorLoginInput,
  type ConnectorLoginSubmission,
} from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { AccountDirectories } from "./accountDirectories.js";
import type { AccountSessions } from "./accountSessions.js";
import {
  completeSignIn,
  hasEnded,
  identityDigest,
  markCredentialStored,
  requireAccount,
  resolveAccount,
} from "./accountStore.js";
import type { CredentialVault } from "./credentialVault.js";
import type { ConnectorsDatabase } from "./database.js";
import type { ConnectorContext, ConnectorDriver, ConnectorSignInResult } from "./driver.js";
import { driverLogger, toConnectorError } from "./failure.js";
import { omitsRequired } from "./grants.js";
import { LoginFlow } from "./loginFlow.js";

interface AccountLoginsDependencies {
  drivers: ReadonlyMap<string, ConnectorDriver>;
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
}

/** 登录失败或取消后，最多等驱动这么久把它启动的工具停下，再删除临时目录。 */
const SETTLE_MS = 5_000;
/** 退出程序时等不了那么久；没删成的以后由 SyncCoordinator 清理。 */
const CLOSING_SETTLE_MS = 200;
const CLOSE_MS = 500;

/** 进行中的和刚结束的登录。同一个连接器只保留最近一次，数量因此不会超过连接器个数。 */
export class AccountLogins {
  private readonly flows = new Map<string, LoginFlow>();
  private readonly running = new Set<Promise<void>>();
  private closed = false;

  constructor(private readonly deps: AccountLoginsDependencies) {}

  list(): ConnectorLogin[] {
    return [...this.flows.values()].map((flow) => flow.view());
  }

  async begin(input: ConnectorLoginInput): Promise<ConnectorLogin> {
    const { database, drivers, vault } = this.deps;
    const driver = drivers.get(input.connectorId);
    if (!driver) throw new ConnectorError("not-found");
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
    const current = input.accountId === null ? null : await vault.readForSignIn(input.accountId);
    if (this.closed) throw new ConnectorError("interrupted");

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
    this.closed = true;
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
    current: Record<string, unknown> | null,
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
    let signingIn: Promise<ConnectorSignInResult> | null = null;
    try {
      const result = await flow.run((prompter) => {
        signingIn = driver.signIn({ grants: input.grants, current }, prompter, {
          ...context,
          logger: driverLogger(logger, scope),
          signal: flow.signal,
          directory,
          toolsDirectory: directories.tools,
        });
        return signingIn;
      });
      const accountId = await this.complete(input, driver, result, directory);
      const granted = new Set(
        result.grants.filter((grant) => grant.state === "granted").map((grant) => grant.id),
      );
      flow.finish({
        kind: "succeeded",
        accountId,
        missingGrants: input.grants.filter((grant) => !granted.has(grant)),
        issue: result.issue ?? null,
        note: result.note,
        // 驱动说不用核对的听它的，例如只在本机同意、没有重新登录。
        unverified: result.unverified ?? (input.accountId !== null && result.identity.key === null),
      });
      logger.info(undefined, "connector signed in", {
        connector: input.connectorId,
        account: accountId,
        granted: granted.size,
        elapsedMs: Date.now() - startedAt,
      });
    } catch (error) {
      const failure = toConnectorError(error, "sign-in", logger);
      flow.finish({ kind: "failed", issue: failure.toIssue() });
      logger.info(undefined, "connector sign-in ended", {
        ...scope,
        code: failure.code,
        ...(failure.traceId ? { traceId: failure.traceId } : {}),
        elapsedMs: Date.now() - startedAt,
      });
      // 界面已经有结果了；驱动可能还在停它启动的工具，过早删除会被它又写回来。
      await Promise.race([
        Promise.allSettled([signingIn]),
        delay(this.closed ? CLOSING_SETTLE_MS : SETTLE_MS, undefined, { ref: false }),
      ]);
      await directories.discard(directory);
    } finally {
      clearInterval(inUse);
    }
  }

  /** 先认账号，再换目录、存凭证，最后才算登录：任何一步失败，原来的账号和目录都不受影响。 */
  private async complete(
    input: ConnectorLoginInput,
    driver: ConnectorDriver,
    result: ConnectorSignInResult,
    directory: string,
  ): Promise<string> {
    const { database, vault, sessions, directories } = this.deps;
    const { connectorId } = input;
    const { key } = result.identity;
    const digest = key === null ? null : identityDigest(connectorId, key);
    const accountId = await database.create((db) => {
      const now = Date.now();
      const id = resolveAccount(db, { connectorId, accountId: input.accountId, digest }, now);
      markCredentialStored(db, id, now);
      return id;
    });
    const offered = new Set(driver.descriptor.grants.map((grant) => grant.id));
    const login = {
      digest,
      identity: result.identity,
      requested: input.grants,
      grants: result.grants.filter((grant) => offered.has(grant.id)),
    };
    const store = async () => {
      await vault.merge(accountId, result.secrets);
      await database.create((db) => completeSignIn(db, accountId, login, Date.now()));
    };
    if (await directories.isUsed(directory))
      await sessions.replacing(accountId, () => directories.adopt(directory, accountId, store));
    else await store();
    await this.deps.onSignedIn({ connector: connectorId, accountId });
    return accountId;
  }
}
