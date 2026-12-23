import type { ConnectorGrantState } from "@mcode/shared";
import { z } from "zod";
import type { ConnectorSecrets } from "../connectors/driver.js";
import type { ServiceCredential } from "./authorization.js";
import { GRANT_SERVICES, type GrantService } from "./tools.js";

const credentialSchema = z.object({
  generation: z.string(),
  issuer: z.string(),
  clientId: z.string(),
  clientSecret: z.string().nullable(),
  accessToken: z.string(),
  refreshToken: z.string().nullable(),
  expiresAt: z.number().nullable(),
}) satisfies z.ZodType<ServiceCredential>;

/**
 * 每个服务一个顶层键：
 * - own：单独授权过，应用信息和令牌整组保存；
 * - shared：和 doc 共用一个令牌；
 * - separate：试过共用，实际调用时被拒绝，补授权时直接单独登录，不再试。
 */
const entrySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("own"), credential: credentialSchema }),
  z.object({ kind: z.literal("shared") }),
  z.object({ kind: z.literal("separate") }),
]);
export type ServiceEntry = z.infer<typeof entrySchema>;

export function readEntry(secrets: ConnectorSecrets, service: GrantService): ServiceEntry | null {
  return entrySchema.safeParse(secrets[service]).data ?? null;
}

export interface HeldCredential {
  /** 令牌实际属于哪个服务；共用时是 doc。刷新要刷新它。 */
  holder: GrantService;
  credential: ServiceCredential;
}

export function readCredential(
  secrets: ConnectorSecrets,
  service: GrantService,
): HeldCredential | null {
  const entry = readEntry(secrets, service);
  if (entry?.kind === "own") return { holder: service, credential: entry.credential };
  return entry?.kind === "shared" && service !== "doc" ? readCredential(secrets, "doc") : null;
}

export function grantStates(secrets: ConnectorSecrets): ConnectorGrantState[] {
  return GRANT_SERVICES.map((id) => ({
    id,
    state: readCredential(secrets, id) ? "granted" : "missing",
  }));
}
