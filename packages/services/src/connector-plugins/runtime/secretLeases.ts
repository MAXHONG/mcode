import { randomUUID } from "node:crypto";
import { ConnectorError } from "@mcode/shared";
import { z } from "zod";
import type { ConnectorSecrets, ConnectorSecretStore } from "#src/connectors/driver.js";
import { onRequest, type RequestEntry } from "./hostMethods.js";

const MAX_SECRETS_CHARS = 256 * 1024;

export const secretsSchema: z.ZodType<ConnectorSecrets> = z.custom<ConnectorSecrets>(
  (value) =>
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    JSON.stringify(value).length <= MAX_SECRETS_CHARS,
);

interface Lease {
  commit(secrets: ConnectorSecrets): Promise<void>;
  abort(reason: ConnectorError): void;
}

const leaseId = z.string().max(100);

/**
 * 把连接器的 begin、commit 接到凭证存放处的 update 上：begin 拿到锁内的最新值，commit 的内容
 * 落盘以后才回应。到时间没有提交，或者进程退出了，就放弃并交还锁。
 */
export class SecretLeases {
  private readonly leases = new Map<string, Lease>();
  private readonly closed = new AbortController();

  constructor(
    private readonly store: ConnectorSecretStore,
    private readonly leaseMs: number,
  ) {}

  requests(): RequestEntry[] {
    return [
      onRequest("secrets/read", z.object({}), async () => ({ secrets: await this.store.read() })),
      onRequest("secrets/begin", z.object({}), () => this.begin()),
      onRequest(
        "secrets/commit",
        z.object({ lease: leaseId, secrets: secretsSchema }),
        async ({ lease, secrets }) => {
          await this.take(lease).commit(secrets);
          return {};
        },
      ),
      onRequest("secrets/abort", z.object({ lease: leaseId }), async ({ lease }) => {
        this.take(lease).abort(new ConnectorError("interrupted"));
        return {};
      }),
    ];
  }

  /** 已经提交的照常存完，只放弃没有提交的。 */
  close(): void {
    const reason = new ConnectorError("interrupted");
    this.closed.abort(reason);
    for (const lease of this.leases.values()) lease.abort(reason);
    this.leases.clear();
  }

  private async begin(): Promise<{ lease: string; secrets: ConnectorSecrets }> {
    const id = randomUUID();
    const locked = Promise.withResolvers<ConnectorSecrets>();
    const decided = Promise.withResolvers<ConnectorSecrets>();
    const saved = this.store.update((current) => {
      // 等锁的时候进程可能已经退出，没有人会来提交。
      this.closed.signal.throwIfAborted();
      const timer = setTimeout(() => {
        this.leases.delete(id);
        decided.reject(new ConnectorError("interrupted"));
      }, this.leaseMs);
      this.leases.set(id, {
        async commit(secrets) {
          clearTimeout(timer);
          decided.resolve(secrets);
          await saved;
        },
        abort(reason) {
          clearTimeout(timer);
          decided.reject(reason);
        },
      });
      locked.resolve(current);
      return decided.promise;
    });
    // 放弃时 update 会失败，这是正常的；没拿到锁的失败从 locked 传出去。
    saved.catch(locked.reject);
    return { lease: id, secrets: await locked.promise };
  }

  private take(id: string): Lease {
    const lease = this.leases.get(id);
    if (!lease) throw new ConnectorError("conflict");
    this.leases.delete(id);
    return lease;
  }
}
