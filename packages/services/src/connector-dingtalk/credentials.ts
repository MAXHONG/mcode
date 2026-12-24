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

/** 收消息的授权。令牌由官方命令行工具存在账号自己的目录里，这里只记登录的是谁。 */
export const MESSAGES_GRANT = "messages";
/** 以本人名义发送。钉钉不单独授权，和收消息是同一次登录；这里记的是用户在 Mcode 里同意过。 */
export const SEND_GRANT = "send";

/**
 * 修改文档。钉钉不单独授权，读文档的那一次同意已经包含修改；这里记的是用户在 Mcode 里也同意过，
 * 没有记的一律不发写请求。
 */
export const EDIT_GRANT = "edit";

const messagesSchema = z.object({
  /** dws 用它选择身份：corpId:userId。 */
  profile: z.string().min(1),
  userId: z.string().min(1),
  /** 本人在消息里的编号；登录时没查到就是 null，用到时再查。 */
  openId: z.string().nullable(),
  signedInAt: z.number(),
});
export type MessagesEntry = z.infer<typeof messagesSchema>;

/** 只在 Mcode 里记着的同意：发送消息、修改文档。 */
const agreementSchema = z.object({ agreedAt: z.number() });
export type Agreement = z.infer<typeof agreementSchema>;

export function agreedToSend(secrets: ConnectorSecrets): boolean {
  return agreementSchema.safeParse(secrets[SEND_GRANT]).success;
}

export function agreedToEdit(secrets: ConnectorSecrets): boolean {
  return agreementSchema.safeParse(secrets[EDIT_GRANT]).success;
}

export function readMessagesEntry(secrets: ConnectorSecrets): MessagesEntry | null {
  return messagesSchema.safeParse(secrets[MESSAGES_GRANT]).data ?? null;
}

/**
 * 每个服务一个顶层键：
 * - own：单独授权过，应用信息和令牌整组保存；
 * - shared：4.7.0 和更早的版本试出来能和 doc 共用一个令牌的，照常使用；现在登录都单独授权，不再写；
 * - separate：shared 的后来被拒绝，要单独授权。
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
  const messages = readMessagesEntry(secrets) !== null;
  const documents = readCredential(secrets, "doc") !== null;
  return [
    ...GRANT_SERVICES.map((id) => ({ id, held: readCredential(secrets, id) !== null })),
    { id: EDIT_GRANT, held: documents && agreedToEdit(secrets) },
    { id: MESSAGES_GRANT, held: messages },
    { id: SEND_GRANT, held: messages && agreedToSend(secrets) },
  ].map(({ id, held }) => ({ id, state: held ? "granted" : "missing" }));
}
