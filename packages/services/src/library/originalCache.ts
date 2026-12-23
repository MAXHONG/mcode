import type { ParsedDocument } from "#src/library-parse/contract.js";
import type { RemoteAccountRef } from "./remote.js";

const MAX_CACHED_DOCUMENTS = 6;
const MAX_CACHED_CHARS = 8_000_000;

/** 从平台读到的一份在线文档。 */
export interface RemoteOriginal {
  parsed: ParsedDocument;
  version: string;
  modifiedAt: number;
  /** 正文的摘要，用来认出“版本变了、内容没变”。 */
  digest: string;
  account: RemoteAccountRef;
  /** 上次向平台确认的时间。 */
  checkedAt: number;
}

type CachedOriginal = { parsed: ParsedDocument } | RemoteOriginal;

/** 最近打开过的原文，只在内存里；本机文件和在线文档共用一份容量，最久没用的先丢。 */
export class OriginalCache {
  private readonly items = new Map<string, CachedOriginal>();

  /** 取出时算作刚用过。 */
  file(key: string): ParsedDocument | null {
    return this.touch(key)?.parsed ?? null;
  }

  remote(documentId: string): RemoteOriginal | null {
    const item = this.touch(remoteKey(documentId));
    return item && "version" in item ? item : null;
  }

  keepFile(key: string, parsed: ParsedDocument): void {
    this.keep(key, { parsed });
  }

  keepRemote(documentId: string, original: RemoteOriginal): void {
    this.keep(remoteKey(documentId), original);
  }

  dropRemote(documentId: string): void {
    this.items.delete(remoteKey(documentId));
  }

  dropAccounts(matches: (account: RemoteAccountRef) => boolean): void {
    for (const [key, item] of this.items)
      if ("account" in item && matches(item.account)) this.items.delete(key);
  }

  private touch(key: string): CachedOriginal | undefined {
    const item = this.items.get(key);
    if (!item) return undefined;
    this.items.delete(key);
    this.items.set(key, item);
    return item;
  }

  private keep(key: string, item: CachedOriginal): void {
    this.items.delete(key);
    if (item.parsed.charCount > MAX_CACHED_CHARS) return;
    this.items.set(key, item);
    let chars = [...this.items.values()].reduce((sum, { parsed }) => sum + parsed.charCount, 0);
    for (const [oldKey, old] of this.items) {
      if (this.items.size <= MAX_CACHED_DOCUMENTS && chars <= MAX_CACHED_CHARS) break;
      this.items.delete(oldKey);
      chars -= old.parsed.charCount;
    }
  }
}

const remoteKey = (documentId: string) => `remote:${documentId}`;
