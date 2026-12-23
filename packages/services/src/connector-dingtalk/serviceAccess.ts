import { ConnectorError } from "@mcode/shared";
import type { ConnectorSecrets, ConnectorSessionContext } from "../connectors/driver.js";
import { refreshCredential, type ServiceCredential } from "./authorization.js";
import { type HeldCredential, readCredential, readEntry } from "./credentials.js";
import type { GrantService } from "./tools.js";

/** 离到期不到这么久就先换新的，避免请求发到一半过期。 */
const REFRESH_AHEAD_MS = 30_000;

export type GrantChange = "granted" | "missing" | "expired";

/** 一个服务的令牌：取用、刷新、失效后的处理。凭证每次都从存放处重读，别的进程可能刚刷新过。 */
export class ServiceAccess {
  /** 最近一次发出去的令牌属于哪一组；被拒绝时据此判断别的进程是不是已经换过。 */
  private lastUsed: string | null = null;
  /** 本进程换过几次。几个调用同时被拒绝时只换一次。 */
  private renewed = 0;

  constructor(
    private readonly service: GrantService,
    private readonly context: ConnectorSessionContext,
    private readonly mcpOrigin: string,
    private readonly report: (service: GrantService, state: GrantChange) => void,
  ) {}

  get renewals(): number {
    return this.renewed;
  }

  async token(): Promise<string> {
    const held = readCredential(await this.context.secrets.read(), this.service);
    if (!held) throw this.unavailable(this.service, "missing");
    const { expiresAt, generation } = held.credential;
    const expiring = expiresAt !== null && expiresAt - this.context.now() < REFRESH_AHEAD_MS;
    const credential = expiring ? await this.refresh(held.holder, generation) : held.credential;
    this.lastUsed = credential.generation;
    return credential.accessToken;
  }

  /** 平台不接受令牌：换一组新的。since 是发出那次请求之前的 renewals。 */
  async renew(since: number): Promise<void> {
    if (this.renewed !== since) return;
    const held = readCredential(await this.context.secrets.read(), this.service);
    if (!held) throw this.unavailable(this.service, "missing");
    if (held.credential.generation === this.lastUsed) {
      await this.refresh(held.holder, held.credential.generation);
    }
  }

  /** 换新之后仍不被接受。和 doc 共用令牌的，记下来改为单独授权。 */
  async reject(): Promise<ConnectorError> {
    const secrets = await this.context.secrets.read();
    if (readEntry(secrets, this.service)?.kind !== "shared") {
      return this.unavailable(this.service, "expired");
    }
    await this.context.secrets.update((current) => ({
      ...current,
      [this.service]: { kind: "separate" },
    }));
    return this.unavailable(this.service, "missing");
  }

  /** 在跨进程锁里刷新：先看别的进程是不是已经换过，新令牌落盘之后才使用。 */
  private async refresh(holder: GrantService, seen: string): Promise<ServiceCredential> {
    let revoked = false;
    const secrets = await this.context.secrets.update(async (current) => {
      const held = readCredential(current, holder);
      if (!held || held.credential.generation !== seen) return current;
      try {
        return await this.exchange(current, held);
      } catch (error) {
        if (!(error instanceof ConnectorError) || error.code !== "signed-out") throw error;
        // 平台明确说授权无效才清掉；断网和平台故障走上面的 throw，凭证保留。
        revoked = true;
        const { [holder]: _revoked, ...rest } = current;
        return rest;
      }
    });
    const held = readCredential(secrets, holder);
    if (!held) throw this.unavailable(holder, revoked ? "expired" : "missing");
    this.renewed++;
    return held.credential;
  }

  private async exchange(
    current: ConnectorSecrets,
    { holder, credential }: HeldCredential,
  ): Promise<ConnectorSecrets> {
    const { mcpOrigin, context } = this;
    // 用会话的 signal，不用单次调用的：某次调用取消时，平台可能已经换发了新令牌。
    const renewed = await refreshCredential(
      { mcpOrigin, fetch: context.fetch, now: () => context.now(), signal: context.signal },
      holder,
      credential,
    );
    return { ...current, [holder]: { kind: "own", credential: renewed } };
  }

  /** doc 是整个连接的登录；其他服务失效只是少一部分内容。 */
  private unavailable(service: GrantService, state: "missing" | "expired"): ConnectorError {
    this.report(service, state);
    if (service === "doc") return new ConnectorError("signed-out");
    return new ConnectorError("permission-missing", { detail: service });
  }
}
