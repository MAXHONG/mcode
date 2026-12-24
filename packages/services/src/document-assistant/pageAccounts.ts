import { createHash } from "node:crypto";
import type { DocumentEditing, EditingAccount } from "#src/connectors/editing.js";

/** 网址里有文档编号时按文档记，没有时（短网址）按网址记；不存网址原文。 */
export function pageKey(url: string, remoteId: string | null): string {
  return remoteId ?? createHash("sha256").update(url).digest("base64url");
}

/** 有没有连接过能改文档的账号。没有时什么都不存，也就不建库。 */
export async function hasAccounts(editing: DocumentEditing): Promise<boolean> {
  return (await editing.accounts()).length > 0;
}

/** 这个产品登录着的账号。 */
export async function signedInTo(
  editing: DocumentEditing,
  connector: string,
): Promise<EditingAccount[]> {
  const accounts = await editing.accounts();
  return accounts.filter((account) => account.connector === connector && account.signedIn);
}
