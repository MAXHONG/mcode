import { ConnectorError, LIBRARY_LIMITS } from "@mcode/shared";
import type { ConnectorDocumentRef } from "#src/connectors/driver.js";
import type { RemoteContent, RemoteOpenOptions } from "#src/library/remote.js";
import type { CallScope, FeishuApi } from "./apiClient.js";
import { readBitable, readBitableInfo } from "./bitable.js";
import { assertCopyAllowed, readFactsOf } from "./documentFacts.js";
import { readDocx } from "./docxContent.js";
import { labelsOf, plainName } from "./labels.js";
import { formatOf } from "./listing.js";
import type { PeopleNames } from "./people.js";
import { decodeDocument, type DocumentId } from "./remoteIds.js";
import { readSpreadsheet } from "./spreadsheet.js";

/** 先取版本：正文是之后读的，中途有人编辑时版本偏旧，下次会再读一遍，不会漏掉。 */
export async function openDocument(
  api: FeishuApi,
  people: PeopleNames,
  document: ConnectorDocumentRef,
  knownVersion: RemoteOpenOptions["knownVersion"],
  scope: CallScope,
): Promise<RemoteContent> {
  const id = decodeDocument(document.remoteId);
  const { title: name, version, modifiedAt } = await readFactsOf(api, id, scope);
  const { brand } = await api.account(scope);
  const facts = { version, modifiedAt, title: plainName(name, labelsOf(brand).untitled) };
  if (knownVersion === version) return { ...facts, kind: "not-modified" };
  if (id.type === "file") return { ...facts, ...(await download(api, id, facts.title, scope)) };

  if (id.type === "bitable") {
    const info = await readBitableInfo(api, id.token, scope);
    // 高级权限本来就不让普通成员复制，说明不了所有者的意思；这时照常读，结果标明没读全。
    if (!info.advanced) await assertCopyAllowed(api, id, scope);
    const { sheets, unread } = await readBitable(api, info, scope);
    return { ...facts, unreadParts: unread, kind: "sheets", sheets };
  }
  await assertCopyAllowed(api, id, scope);
  if (id.type === "sheet") {
    const { sheets, unread } = await readSpreadsheet(api, id.token, scope);
    return { ...facts, unreadParts: unread, kind: "sheets", sheets };
  }
  const { text, unreadParts } = await readDocx(api, people, id.token, scope);
  return { ...facts, unreadParts, kind: "text", format: "markdown", text };
}

const TEXT_FORMATS: ReadonlySet<string> = new Set(["markdown", "text", "html", "csv"]);

async function download(api: FeishuApi, id: DocumentId, title: string, scope: CallScope) {
  const format = formatOf(id, title);
  if (!format) throw new ConnectorError("document-unsupported");
  const { maxFileBytes, maxTextFileBytes } = LIBRARY_LIMITS;
  const request = { route: "file-download", path: `/drive/v1/files/${id.token}/download` } as const;
  try {
    const limit = TEXT_FORMATS.has(format) ? maxTextFileBytes : maxFileBytes;
    return { kind: "file" as const, format, bytes: await api.file(request, scope, limit) };
  } catch (error) {
    // 元数据刚刚还能读，说明能看不能下载：所有者关闭了下载。
    if (error instanceof ConnectorError && error.code === "document-forbidden") {
      throw new ConnectorError("document-restricted", { traceId: error.traceId });
    }
    throw error;
  }
}
