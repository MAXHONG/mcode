import {
  type ConnectorContext,
  ConnectorError,
  delay,
  downloadFile,
  type HttpResult,
  request,
} from "@mcode-dev/connector-sdk";
import {
  parseMultistatus,
  PROPFIND_BODY,
  type Resource,
  type ResourceFacts,
} from "./multistatus.js";
import { pathSegments, type RemotePath, segmentsOf, urlOf } from "./remotePath.js";

export interface WebDavAccount {
  /** 以“/”结尾。密码只发给这个源。 */
  server: string;
  username: string;
  password: string;
}

export interface FolderEntry extends ResourceFacts {
  path: RemotePath;
}

export interface FolderListing {
  entries: FolderEntry[];
  /** 服务器说没有给全，或者有认不出来、放不下的条目。 */
  truncated: boolean;
}

export interface DownloadedFile {
  path: string;
  sizeBytes: number;
}

const REQUEST_MS = 60_000;
/** 一个文件夹的回应最多读这么多，大约六万个文件。 */
const MAX_LISTING_BYTES = 32 * 1024 * 1024;
const MAX_LISTING_PAGES = 1_000;
/** Mcode 对 id 的上限。 */
const MAX_PATH_CHARS = 1_000;
/** 服务器只要求等一小会儿时自己等，不让列了一半的目录从头再来。 */
const MAX_PATIENCE_MS = 15_000;
const MAX_WAITS = 3;
/** signed-out 的 detail：服务器只接受别的登录方式，换密码也没用。 */
export const NO_PASSWORD_SIGN_IN = "basic-not-offered";
/** 坚果云请求太多时回 503，不说要等多久；它按 30 分钟一段计数。 */
const BLOCKED_RETRY_MS = 10 * 60_000;

/** 一个账号的全部 WebDAV 请求。只用 PROPFIND 和 GET，不会改动网盘里的任何内容。 */
export class WebDavClient {
  constructor(
    private readonly context: Pick<ConnectorContext, "fetch" | "directory">,
    private readonly account: WebDavAccount,
  ) {}

  get server(): string {
    return this.account.server;
  }

  urlOf(path: RemotePath): string {
    return urlOf(this.server, path);
  }

  /** 一个文件或文件夹自己的信息。 */
  async stat(path: RemotePath, signal: AbortSignal): Promise<ResourceFacts> {
    const { resources } = await this.propfind(this.urlOf(path), "0", signal);
    const [resource] = resources;
    if (!resource) throw new ConnectorError("platform-changed");
    if (resource.status !== 200) throw failureOf(resource.status);
    if (!resource.facts) throw new ConnectorError("document-forbidden");
    return resource.facts;
  }

  /** 一个文件夹的直接下级。 */
  async list(folder: RemotePath, signal: AbortSignal): Promise<FolderListing> {
    let resources: Resource[] = [];
    let next: string | null = this.urlOf(folder);
    for (let page = 0; next; page++) {
      if (page === MAX_LISTING_PAGES) return this.toListing(folder, resources, true);
      const answer = await this.propfind(next, "1", signal);
      resources = resources.concat(answer.resources);
      next = answer.next;
    }
    return this.toListing(folder, resources, false);
  }

  async download(path: RemotePath, maxBytes: number, signal: AbortSignal): Promise<DownloadedFile> {
    const result = await this.patiently(signal, () =>
      downloadFile(this.context, this.urlOf(path), {
        headers: { authorization: this.authorization },
        signal,
        maxBytes,
      }),
    );
    if (result.path === null) {
      const failure = failureOf(result.status, result);
      // 刚刚还看得到它的信息，说明能看不能下载，例如 Nextcloud 上关闭了下载的分享。
      throw failure.code === "document-forbidden"
        ? new ConnectorError("document-restricted")
        : failure;
    }
    return { path: result.path, sizeBytes: result.sizeBytes };
  }

  private async propfind(
    url: string,
    depth: "0" | "1",
    signal: AbortSignal,
  ): Promise<{ resources: Resource[]; next: string | null }> {
    const result = await this.patiently(signal, () =>
      request(this.context.fetch, url, {
        method: "PROPFIND",
        headers: {
          authorization: this.authorization,
          depth,
          "content-type": "application/xml; charset=utf-8",
          accept: "application/xml, text/xml",
        },
        body: PROPFIND_BODY,
        signal,
        timeoutMs: REQUEST_MS,
        maxBytes: MAX_LISTING_BYTES,
      }),
    );
    if (result.status !== 207) throw failureOf(result.status, result);
    return {
      resources: parseMultistatus(result.body, result.headers.get("content-type")),
      next: this.nextPage(result),
    };
  }

  /** 坚果云的大文件夹一次只给一部分，下一页的地址在 Link 头里。 */
  private nextPage(result: HttpResult): string | null {
    const [, target] =
      /<([^>]*)>\s*;[^,]*\brel="?next\b/iu.exec(result.headers.get("link") ?? "") ?? [];
    if (!target) return null;
    const url = URL.canParse(target, result.url) ? new URL(target, result.url) : null;
    if (url?.origin !== new URL(this.server).origin) throw new ConnectorError("platform-changed");
    return url.href;
  }

  private toListing(
    folder: RemotePath,
    resources: readonly Resource[],
    cutShort: boolean,
  ): FolderListing {
    const base = [...(pathSegments(this.server) ?? []), ...segmentsOf(folder)];
    const { prefix, self } = locate(base, resources);
    const entries = new Map<string, FolderEntry>();
    let truncated = cutShort || (self !== null && self.status !== 200);
    for (const { segments, status, facts } of resources) {
      if (segments.length !== prefix.length + 1 || !startsWith(segments, prefix)) continue;
      // 208、508：服务器发现目录绕回了自己，没有往下列。
      if (status === 208 || status === 508) truncated = true;
      if (status !== 200 || !facts) continue;
      const path = `${folder}${segments.at(-1)}${facts.folder ? "/" : ""}`;
      if (path.length > MAX_PATH_CHARS) truncated = true;
      else entries.set(path, { path, ...facts });
    }
    return { entries: [...entries.values()], truncated };
  }

  private get authorization(): string {
    const { username, password } = this.account;
    return `Basic ${Buffer.from(`${username}:${password}`, "utf8").toString("base64")}`;
  }

  private async patiently<T>(signal: AbortSignal, send: () => Promise<T>): Promise<T> {
    for (let waits = 0; ; waits++) {
      try {
        return await send();
      } catch (error) {
        const limited = error instanceof ConnectorError && error.code === "rate-limited";
        const wait = limited && error.retryAt ? error.retryAt - Date.now() : null;
        if (wait === null || wait > MAX_PATIENCE_MS || waits === MAX_WAITS) throw error;
        await delay(Math.max(wait, 1_000), signal);
      }
    }
  }
}

/**
 * 找出回应里的地址从哪里开始算。多数服务器和请求的路径一致，个别的不列文件夹自己；放在反向代理
 * 后面的可能少一段或多一段前缀，这时按“文件夹自己最短、其余都在它下面”来认。认不出来不猜。
 */
function locate(
  requested: string[],
  resources: readonly Resource[],
): { prefix: string[]; self: Resource | null } {
  const self = resources.find(
    ({ segments }) => segments.length === requested.length && startsWith(segments, requested),
  );
  if (self) return { prefix: requested, self };
  const onlyChildren = resources.every(
    ({ segments }) => segments.length === requested.length + 1 && startsWith(segments, requested),
  );
  if (resources.length > 0 && onlyChildren) return { prefix: requested, self: null };
  const shortest = resources.reduce<Resource | null>(
    (found, item) => (found && found.segments.length <= item.segments.length ? found : item),
    null,
  );
  const consistent =
    shortest?.facts?.folder &&
    resources.every(
      (item) =>
        item === shortest ||
        (item.segments.length > shortest.segments.length &&
          startsWith(item.segments, shortest.segments)),
    );
  if (!shortest || !consistent) throw new ConnectorError("platform-changed");
  return { prefix: shortest.segments, self: shortest };
}

function startsWith(segments: readonly string[], prefix: readonly string[]): boolean {
  return prefix.every((segment, index) => segments[index] === segment);
}

/** 没有成功的状态码换成 Mcode 的错误码；回应的内容只用来认出限流，不带出去。 */
export function failureOf(
  status: number,
  result?: Pick<HttpResult, "body" | "headers">,
): ConnectorError {
  switch (status) {
    case 401: {
      const offered = result?.headers.get("www-authenticate");
      return offered && !/\bbasic\b/iu.test(offered)
        ? new ConnectorError("signed-out", { detail: NO_PASSWORD_SIGN_IN })
        : new ConnectorError("signed-out");
    }
    case 403:
      return new ConnectorError("document-forbidden");
    case 404:
    case 410:
      return new ConnectorError("document-removed");
    case 423:
      // 有人正在编辑，服务器锁住了它，过一会儿就好。
      return new ConnectorError("conflict");
    case 503:
      if (result && new TextDecoder().decode(result.body).includes("BlockedTemporarily"))
        return new ConnectorError("rate-limited", { retryAt: Date.now() + BLOCKED_RETRY_MS });
      return new ConnectorError("platform-failed", { detail: "503" });
    default:
      // 507 是服务器自己的空间满了，和其他服务器故障一样，等它恢复。
      return status >= 500
        ? new ConnectorError("platform-failed", { detail: String(status) })
        : new ConnectorError("platform-changed", { detail: String(status) });
  }
}
