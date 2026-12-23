import {
  ConnectorError,
  type ConnectorGrantState,
  type ConnectorLogin,
  type ConnectorLoginInput,
  type ConnectorLoginSubmission,
} from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import {
  completeSignIn,
  identityDigest,
  markCredentialStored,
  requireAccount,
  resolveAccount,
} from "./accountStore.js";
import type { CredentialVault } from "./credentialVault.js";
import type { ConnectorsDatabase } from "./database.js";
import type { ConnectorContext, ConnectorDriver, ConnectorSignInResult } from "./driver.js";
import { driverLogger, toConnectorError } from "./failure.js";
import { LoginFlow } from "./loginFlow.js";

interface AccountLoginsDependencies {
  drivers: ReadonlyMap<string, ConnectorDriver>;
  database: ConnectorsDatabase;
  vault: CredentialVault;
  /** 登录时还没有账号，这里的请求不计入本月次数。 */
  context: Pick<ConnectorContext, "fetch" | "now" | "appVersion">;
  stepMs: number;
  logger: ServiceLogger;
  onChanged(): void;
  onSignedIn(account: { connector: string; accountId: string }): Promise<void>;
}

const UNVERIFIED_NOTE =
  "平台没有告诉 Mcode 这次登录的是谁，请确认用的是原来的账号。\n" +
  "The platform did not say who signed in. Make sure it is the same account as before.";

/** 进行中的和刚结束的登录。同一个连接器只保留最近一次，数量因此不会超过连接器个数。 */
export class AccountLogins {
  private readonly flows = new Map<string, LoginFlow>();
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
    if (input.accountId !== null) {
      const accountId = input.accountId;
      const row = await database.read((db) => requireAccount(db, accountId), null);
      if (row?.connector_id !== input.connectorId) throw new ConnectorError("not-found");
    }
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
    void this.run(flow, driver, input, current);
    this.deps.onChanged();
    return flow.view();
  }

  submit(input: ConnectorLoginSubmission): void {
    const flow = this.flows.get(input.loginId);
    if (!flow) throw new ConnectorError("not-found");
    if (input.kind === "callback") flow.submitAddress(input.url);
    else flow.submitForm(input.values);
  }

  dismiss(loginId: string): void {
    const flow = this.flows.get(loginId);
    if (!flow) return;
    this.drop(flow);
    this.deps.onChanged();
  }

  close(): void {
    this.closed = true;
    for (const flow of this.flows.values()) this.drop(flow);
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
    const { logger, context } = this.deps;
    const scope = {
      connector: input.connectorId,
      ...(input.accountId ? { account: input.accountId } : {}),
    };
    const startedAt = Date.now();
    try {
      const result = await flow.run(async (prompter) =>
        driver.signIn({ grants: input.grants, current }, prompter, {
          ...context,
          logger: driverLogger(logger, scope),
          signal: flow.signal,
        }),
      );
      const accountId = await this.complete(input, driver, result);
      const granted = new Set(
        result.grants.filter((grant) => grant.state === "granted").map((grant) => grant.id),
      );
      const unverified = input.accountId !== null && result.identity.key === null;
      const notes = [result.note, unverified ? UNVERIFIED_NOTE : null].filter(Boolean);
      flow.finish({
        kind: "succeeded",
        accountId,
        missingGrants: input.grants.filter((grant) => !granted.has(grant)),
        note: notes.length > 0 ? notes.join("\n") : null,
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
    }
  }

  /** 先认账号，再存凭证，最后才算登录：任何一步失败，原来的账号和凭证都不受影响。 */
  private async complete(
    input: ConnectorLoginInput,
    driver: ConnectorDriver,
    result: ConnectorSignInResult,
  ): Promise<string> {
    const { database, vault } = this.deps;
    const { connectorId } = input;
    const { key } = result.identity;
    const digest = key === null ? null : identityDigest(connectorId, key);
    const accountId = await database.create((db) => {
      const now = Date.now();
      const id = resolveAccount(db, { connectorId, accountId: input.accountId, digest }, now);
      markCredentialStored(db, id, now);
      return id;
    });
    await vault.merge(accountId, result.secrets);
    const offered = new Set(driver.descriptor.grants.map((grant) => grant.id));
    const grants: ConnectorGrantState[] = result.grants.filter((grant) => offered.has(grant.id));
    await database.create((db) =>
      completeSignIn(db, accountId, { digest, identity: result.identity, grants }, Date.now()),
    );
    await this.deps.onSignedIn({ connector: connectorId, accountId });
    return accountId;
  }
}
