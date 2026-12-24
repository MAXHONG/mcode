import { ConnectorError } from "@mcode/shared";
import { z } from "zod";
import type {
  EditPlaceNow,
  PreparedChange,
  SavedVersion,
  SkippedPlace,
} from "../../connectors/editingData.js";
import { isObject, type JsonObject, requireList, requireObject } from "../shape.js";
import { contentDigest } from "./jsonml.js";
import { EVERYWHERE, notUndoable, skip } from "./plan.js";
import { defineStep, type EditScope, encodeRequest, type Send, toApplied } from "./scope.js";
import { readRevision } from "./sheetRevision.js";
import { readDocument, readVersion } from "./textDocument.js";

/** 历史版本：存、整篇退回、存了之后有没有别人改过。文字文档和在线表格共用同一组接口。 */
export type VersionedKind = "text" | "sheet";

/** 钉钉标准版的历史只留 3 天；手动存的是不是也会到期没有查到，按 3 天说。 */
export const VERSION_KEPT_DAYS = 3;

const versionSchema = z.object({
  version: z.number(),
  /** 在线表格存版本之前的修订号，用来查之后有没有别人改过。 */
  revision: z.number().nullable(),
});

function decodeVersion(versionId: string): z.infer<typeof versionSchema> {
  try {
    return versionSchema.parse(JSON.parse(versionId));
  } catch {
    throw new ConnectorError("invalid-request");
  }
}

export async function saveVersion(
  scope: EditScope,
  kind: VersionedKind,
  send: Send,
): Promise<SavedVersion | null> {
  // 在存之前取：之间有人改了，宁可多提醒一次，也不能漏掉。
  const revision = kind === "sheet" ? await readRevision(scope) : null;
  const outcome = await send("doc", "save_doc_version", { nodeId: scope.nodeId });
  if (outcome.state === "refused") {
    if (outcome.issue.code === "document-unsupported") return null;
    const { code, ...extra } = outcome.issue;
    throw new ConnectorError(code, extra);
  }
  if (outcome.state !== "applied") throw new ConnectorError("platform-failed");
  const { savedVersion } = outcome.body;
  // 存成了却没说是哪一版，以后退不回去，等于没有。
  if (typeof savedVersion !== "number") return null;
  return { versionId: JSON.stringify({ version: savedVersion, revision }), restorable: true };
}

export async function changesSince(
  scope: EditScope,
  versionId: string,
): Promise<{ others: boolean | null }> {
  const { version, revision } = decodeVersion(versionId);
  return {
    others:
      revision === null
        ? await othersEditedText(scope, version)
        : await othersEditedSheet(scope, revision),
  };
}

/**
 * 版本列表里，比我们存的那一版新的如果是另一个人的，就是别人改过。列表隔一段时间才存一次，
 * 所以没有看到不等于没有，只能说不清楚。
 */
async function othersEditedText(scope: EditScope, version: number): Promise<true | null> {
  const body = await scope.read("doc", "list_doc_versions", { nodeId: scope.nodeId });
  const versions = requireList(body, "versions").map(requireObject);
  const mine = versions.find((entry) => entry.version === version)?.userId;
  if (typeof mine !== "string" || !mine) return null;
  const others = versions.some(
    (entry) =>
      typeof entry.version === "number" &&
      entry.version > version &&
      typeof entry.userId === "string" &&
      entry.userId !== "" &&
      entry.userId !== mine,
  );
  return others || null;
}

/** 平台规定一次最多查 20 个修订号；差得太多就不一页页查了，说不清楚。 */
const REVISIONS_PER_CALL = 20;
const MAX_CALLS = 10;

async function othersEditedSheet(scope: EditScope, since: number): Promise<boolean | null> {
  const latest = await readRevision(scope);
  if (latest < since || latest - since > REVISIONS_PER_CALL * MAX_CALLS) return null;
  for (let from = since; from < latest; from += REVISIONS_PER_CALL) {
    const until = Math.min(from + REVISIONS_PER_CALL, latest);
    const changesets = await readChangesets(scope, from, until);
    if (changesets.some(({ isSelfEdit }) => isSelfEdit === false)) return true;
    // 少给了几次，或没说是谁改的，都不能说没有。
    if (changesets.length < until - from) return null;
    if (changesets.some(({ isSelfEdit }) => isSelfEdit !== true)) return null;
  }
  return false;
}

async function readChangesets(
  scope: EditScope,
  startRevision: number,
  endRevision: number,
): Promise<JsonObject[]> {
  const { changesetsJson } = await scope.read("sheet", "get_sheet_changeset", {
    nodeId: scope.nodeId,
    startRevision,
    endRevision,
  });
  let changesets: unknown;
  try {
    changesets = JSON.parse(String(changesetsJson));
  } catch {
    throw new ConnectorError("platform-changed");
  }
  if (!Array.isArray(changesets) || !changesets.every(isObject))
    throw new ConnectorError("platform-changed");
  return changesets;
}

/** 整篇退回到一个版本。 */
export const VERSION_RESTORE = "version.restore";

const restoreSchema = z.object({
  version: z.number(),
  /** 动手之前的样子：文字文档是内容的摘要，在线表格是修订号。 */
  before: z.union([z.string(), z.number()]),
});
type RestoreRequest = z.infer<typeof restoreSchema>;

export async function prepareRestore(scope: EditScope, versionId: string): Promise<PreparedChange> {
  const { version, revision } = decodeVersion(versionId);
  const before =
    revision === null ? contentDigest(await readDocument(scope)) : await readRevision(scope);
  const skipped: SkippedPlace[] = [];
  if (typeof before === "string" && contentDigest(await readVersion(scope, version)) === before)
    skipped.push(skip(0, EVERYWHERE, "unchanged"));
  const request: RestoreRequest = { version, before };
  return {
    steps:
      skipped.length > 0
        ? []
        : [
            {
              request: encodeRequest(VERSION_RESTORE, request),
              grant: "edit",
              resend: "never",
              places: [
                {
                  item: 0,
                  columnId: null,
                  spot: EVERYWHERE,
                  place: null,
                  before: null,
                  after: null,
                  restore: null,
                  undoable: false,
                },
              ],
            },
          ],
    skipped,
    affectsEveryone: true,
  };
}

export const versionRestore = defineStep(restoreSchema, {
  async apply(scope, { version, before }, send) {
    const now =
      typeof before === "string"
        ? contentDigest(await readDocument(scope))
        : await readRevision(scope);
    if (now !== before) throw new ConnectorError("conflict");
    return toApplied(await send("doc", "revert_doc_version", { nodeId: scope.nodeId, version }));
  },

  async check(scope, { version, before }, { places }) {
    const now =
      typeof before === "string"
        ? await restoredText(scope, version, before)
        : await restoredSheet(scope, version, before);
    return { places: places.map(() => now), receipt: null };
  },

  undo: async (_scope, _request, { places }) => notUndoable(places),
});

const RESTORED: EditPlaceNow = { state: "as-written", shown: "", place: null, mark: null };

async function restoredText(
  scope: EditScope,
  version: number,
  before: string,
): Promise<EditPlaceNow> {
  const now = contentDigest(await readDocument(scope));
  if (now === before) return { state: "as-before" };
  return now === contentDigest(await readVersion(scope, version)) ? RESTORED : { state: "unclear" };
}

/** 在线表格读不到旧版本的内容，看修改记录里最后一次是不是退回到这一版。 */
async function restoredSheet(
  scope: EditScope,
  version: number,
  before: number,
): Promise<EditPlaceNow> {
  const latest = await readRevision(scope);
  if (latest === before) return { state: "as-before" };
  if (latest < before || latest - before > REVISIONS_PER_CALL) return { state: "unclear" };
  const last = (await readChangesets(scope, before, latest)).at(-1);
  const reset = isObject(last?.reset) ? last.reset : {};
  const restored = last?.eventType === "STATE_RESET" && reset.targetRevision === version;
  return restored ? RESTORED : { state: "unclear" };
}
