import { createHash } from "node:crypto";
import type { DocumentEditing, EditingAccount } from "#src/connectors/editing.js";
import type { LibraryRemoteIndex } from "#src/library/catalog.js";

/** 网址里有文档编号时按文档记，没有时（短网址）按网址记；不存网址原文。 */
export function pageKey(url: string, remoteId: string | null): string {
  return remoteId ?? createHash("sha256").update(url).digest("base64url");
}

export const isUsable = ({ signedIn, documents }: EditingAccount) =>
  signedIn && documents.state === "granted";

/** 资料库里这一篇登记在哪几个还能用的账号名下，不联网。 */
export async function registeredIn(
  remoteIndex: LibraryRemoteIndex,
  document: { connector: string; remoteId: string },
  accounts: readonly EditingAccount[],
): Promise<Awaited<ReturnType<LibraryRemoteIndex["find"]>>> {
  const usable = new Set(accounts.filter(isUsable).map(({ accountId }) => accountId));
  const found = await remoteIndex.find(document);
  return found.filter(({ accountId }) => usable.has(accountId));
}
