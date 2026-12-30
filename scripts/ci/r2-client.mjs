/**
 * 官网 R2 桶（默认 mcode-releases）的最小 S3 客户端，发布安装包和插件市场共用。
 *
 * 为什么用 S3 兼容接口：只有 S3 接口能使用“桶级”权限的令牌（泄露也只能动这一个桶）；
 * Cloudflare REST 对象接口要求账户级 R2 权限，范围太大。这里只用 Node 内置模块手写
 * SigV4 签名，不引入任何 npm 依赖，避免在持有令牌的 CI 步骤里执行第三方代码。
 */
import { createHash, createHmac } from "node:crypto";

export const sha256Hex = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();

function encodeKey(key) {
  return key
    .split("/")
    .map((part) =>
      encodeURIComponent(part).replace(
        /[!'()*]/g,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join("/");
}

/** 再试也不会变的状态：没有权限、不存在、写入条件不满足。 */
const FINAL_STATUSES = new Set([403, 404, 412]);

export async function withRetry(label, fn) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const response = await fn();
      if (response.ok || FINAL_STATUSES.has(response.status) || attempt >= 4) {
        return response;
      }
      console.warn(`  ${label} -> ${response.status}, retry ${attempt}`);
    } catch (error) {
      if (attempt >= 4) throw error;
      console.warn(`  ${label} failed (${error.message}), retry ${attempt}`);
    }
    await new Promise((resolve) => setTimeout(resolve, attempt * 3000));
  }
}

/**
 * 从环境变量建立客户端；缺少账户或令牌时返回 null。
 *   CLOUDFLARE_ACCOUNT_ID  Cloudflare 账户 ID
 *   R2_ACCESS_KEY_ID       仅限 mcode-releases 桶读写的 R2 令牌 ID
 *   R2_SECRET_ACCESS_KEY   该令牌 Token value 的 SHA-256（hex），即 R2 的 S3 Secret Access Key
 *   MCODE_R2_BUCKET        可选，默认 mcode-releases
 */
export function createR2Client(env = process.env) {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID?.trim();
  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim();
  const bucket = env.MCODE_R2_BUCKET?.trim() || "mcode-releases";
  if (!accountId || !accessKeyId || !secretAccessKey) return null;
  const host = `${accountId}.r2.cloudflarestorage.com`;

  /** AWS SigV4（region=auto, service=s3）。key 为 null 时请求桶本身；conditions 放 if-match、if-none-match。 */
  async function s3(method, key, { body, contentType, query = "", conditions = {} } = {}) {
    const path = key === null ? `/${bucket}` : `/${bucket}/${encodeKey(key)}`;
    const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
    const day = amzDate.slice(0, 8);
    const payloadHash = body === undefined ? sha256Hex("") : sha256Hex(body);
    const headers = {
      host,
      "x-amz-content-sha256": payloadHash,
      "x-amz-date": amzDate,
      ...(contentType ? { "content-type": contentType } : {}),
      ...conditions,
    };
    const signedHeaderNames = Object.keys(headers).sort();
    const canonicalRequest = [
      method,
      path,
      query,
      signedHeaderNames.map((name) => `${name}:${headers[name]}\n`).join(""),
      signedHeaderNames.join(";"),
      payloadHash,
    ].join("\n");
    const scope = `${day}/auto/s3/aws4_request`;
    const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256Hex(canonicalRequest)].join(
      "\n",
    );
    const signingKey = hmac(
      hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), "auto"), "s3"),
      "aws4_request",
    );
    const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
    const { host: _host, ...sendHeaders } = headers;
    return fetch(`https://${host}${path}${query ? `?${query}` : ""}`, {
      method,
      ...(body === undefined ? {} : { body }),
      headers: {
        ...sendHeaders,
        authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaderNames.join(";")}, Signature=${signature}`,
      },
    });
  }

  /**
   * 读取远端对象大小。Node fetch 不会把 HEAD 响应的 content-length 暴露出来，
   * 因此用 ListObjectsV2（prefix=key）读 <Size>。
   */
  async function remoteSize(key) {
    const query = `list-type=2&max-keys=5&prefix=${encodeURIComponent(key)}`;
    const response = await withRetry(`LIST ${key}`, () => s3("GET", null, { query }));
    if (!response.ok) return null;
    const xml = await response.text();
    for (const match of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const entry = match[1];
      const entryKey = entry.match(/<Key>([\s\S]*?)<\/Key>/)?.[1]?.replace(/&amp;/g, "&");
      if (entryKey === key) return Number(entry.match(/<Size>(\d+)<\/Size>/)?.[1]);
    }
    return null;
  }

  return { s3, remoteSize };
}
