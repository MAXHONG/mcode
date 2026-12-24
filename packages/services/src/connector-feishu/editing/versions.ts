import { ConnectorError } from "@mcode/shared";
import type { SavedVersion } from "#src/connectors/editingData.js";
import type { CallScope, FeishuApi } from "../apiClient.js";
import { fieldsOf, listOf, optionalText, secondsOf } from "../payload.js";
import type { PeopleNames } from "../people.js";
import { tokenOf } from "../remoteIds.js";
import { missingScopes } from "../scopes.js";
import { writeRoute } from "../writeRoutes.js";
import type { FeishuWriter } from "../writeClient.js";
import type { EditableId } from "./documents.js";

const MAX_NAME = 200;

/** 平台的版本是一份只读的副本。多维表格没有，少给了这一项权限时也存不了。 */
export async function saveVersion(
  api: FeishuApi,
  writer: FeishuWriter,
  { type, token }: EditableId,
  name: string,
  scope: CallScope,
): Promise<SavedVersion | null> {
  if (type === "bitable") return null;
  const { scopes } = await api.account(scope);
  if (missingScopes("edit", scopes).length > 0) throw new ConnectorError("permission-missing");
  if (!scopes.includes(writeRoute("version-save").scope)) return null;
  const outcome = await writer.send(
    {
      write: "version-save",
      document: token,
      ready: async () => ({ body: { name: name.slice(0, MAX_NAME), obj_type: type } }),
      permitted: async () => true,
    },
    scope.signal,
  );
  if (outcome.state === "applied")
    return { versionId: tokenOf(outcome.data.version), restorable: false };
  if (outcome.state === "refused") throw new ConnectorError(outcome.issue.code, outcome.issue);
  scope.signal.throwIfAborted();
  // 说不清存没存成，当作没有存成：重存只会多一个版本。
  throw new ConnectorError("platform-failed");
}

/** 平台只说最后一次是谁、什么时候改的：是本人时，中间有没有别人改过就看不出来。 */
export async function changesSince(
  api: FeishuApi,
  people: PeopleNames,
  { type, token }: EditableId,
  versionId: string,
  scope: CallScope,
): Promise<{ others: boolean | null }> {
  const { scopes } = await api.account(scope);
  if (type === "bitable" || !scopes.includes(writeRoute("version-save").scope))
    return { others: null };
  const version = await api.data(
    {
      route: "document-version",
      path: `/drive/v1/files/${token}/versions/${tokenOf(versionId)}`,
      query: { obj_type: type },
    },
    scope,
  );
  const { metas } = await api.data(
    {
      route: "document-facts",
      method: "POST",
      path: "/drive/v1/metas/batch_query",
      query: { user_id_type: "open_id" },
      body: { request_docs: [{ doc_token: token, doc_type: type }], with_url: false },
    },
    scope,
  );
  const [meta] = listOf(metas ?? []);
  if (!meta) throw new ConnectorError("document-forbidden");
  const { latest_modify_time: changedAt, latest_modify_user: changedBy } = fieldsOf(meta);
  if (secondsOf(changedAt) <= secondsOf(version.create_time)) return { others: false };
  const by = optionalText(changedBy);
  const self = await people.self(scope);
  return { others: by === null || by === self ? null : true };
}
