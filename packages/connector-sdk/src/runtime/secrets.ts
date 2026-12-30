import type { ConnectorSecrets, ConnectorSecretStore } from "../contract.js";
import type { Peer } from "./peer.js";

/** 凭证只存在 Mcode 那边。每次都问最新的，不在这里留一份。 */
export class SecretStore implements ConnectorSecretStore {
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly peer: Peer) {}

  async read(): Promise<ConnectorSecrets> {
    const { secrets } = await this.peer.request<{ secrets: ConnectorSecrets }>("secrets/read", {});
    return secrets;
  }

  /** 本进程里先排队，跨进程的锁由 Mcode 管。 */
  update(
    change: (current: ConnectorSecrets) => ConnectorSecrets | Promise<ConnectorSecrets>,
  ): Promise<ConnectorSecrets> {
    const result = this.queue.then(() => this.exchange(change));
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** 正在换令牌时不能退出：平台已经作废旧令牌，新的还没落盘。 */
  async idle(): Promise<void> {
    await this.queue;
  }

  private async exchange(
    change: (current: ConnectorSecrets) => ConnectorSecrets | Promise<ConnectorSecrets>,
  ): Promise<ConnectorSecrets> {
    const { lease, secrets } = await this.peer.request<{
      lease: string;
      secrets: ConnectorSecrets;
    }>("secrets/begin", {});
    const before = JSON.stringify(secrets);
    let next: ConnectorSecrets;
    try {
      next = await change(secrets);
    } catch (error) {
      await this.peer.request("secrets/abort", { lease }).catch(() => undefined);
      throw error;
    }
    // 别的进程已经换过时不用再写一遍。
    if (JSON.stringify(next) === before) await this.peer.request("secrets/abort", { lease });
    else await this.peer.request("secrets/commit", { lease, secrets: next });
    return next;
  }
}
