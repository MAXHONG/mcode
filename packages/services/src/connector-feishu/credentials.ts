import type { ConnectorSecrets } from "#src/connectors/driver.js";
import type { FeishuBrand } from "./endpoints.js";
import { requestedScopes } from "./scopes.js";

/** 为这个人创建的应用。重新登录时继续用它，免得在飞书里越建越多。 */
export interface AppCredentials {
  id: string;
  secret: string;
  brand: FeishuBrand;
  /** 已经为应用申请过的权限；要用的不在里面时，先给应用补上再授权。 */
  scopes: string[];
}

export interface UserTokens {
  accessToken: string;
  accessExpiresAt: number;
  /** 平台没有给时为 null：到期后只能重新登录。 */
  refreshToken: string | null;
  scopes: string[];
}

export interface FeishuSecrets {
  app: AppCredentials | null;
  /** 授权失效后为 null，应用还在。 */
  tokens: UserTokens | null;
}

/** 读不懂的部分当作没有：界面会要求重新登录，而不是拿残缺的凭证去请求。 */
export function readSecrets(secrets: ConnectorSecrets | null): FeishuSecrets {
  return { app: readApp(secrets?.app), tokens: readTokens(secrets?.tokens) };
}

function readApp(value: unknown): AppCredentials | null {
  if (!isObject(value)) return null;
  const { id, secret, brand, scopes } = value;
  if (!isText(id) || !isText(secret) || (brand !== "feishu" && brand !== "lark")) return null;
  // 只有文档的旧版没有记下权限，应用是按文档这一项创建的。
  const known = Array.isArray(scopes) ? scopes.filter(isText) : requestedScopes(["documents"]);
  return { id, secret, brand, scopes: known };
}

function readTokens(value: unknown): UserTokens | null {
  if (!isObject(value)) return null;
  const { accessToken, accessExpiresAt, refreshToken, scopes } = value;
  if (!isText(accessToken) || typeof accessExpiresAt !== "number") return null;
  return {
    accessToken,
    accessExpiresAt,
    refreshToken: isText(refreshToken) ? refreshToken : null,
    scopes: Array.isArray(scopes) ? scopes.filter(isText) : [],
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}
