import { ConnectorError } from "@mcode/shared";
import type { SavedVersion } from "#src/connectors/editingData.js";
import type { OpenDocument } from "./documentBook.js";
import { listDocuments, updateDocument, type VersionState } from "./documentStore.js";
import type { TaskSession } from "./taskSession.js";
import { isAccountIssue, toTaskStop } from "./taskStop.js";

/** 没存成时一共试几次。 */
const MAX_TRIES = 2;

/** 第一次写之前先存一个历史版本。返回存成了没有；failed 的要先问用户，forbidden 的不能改。 */
export async function ensureVersion(
  session: TaskSession,
  document: OpenDocument,
): Promise<VersionState> {
  const { taskId } = session;
  const known = await session.read(
    (db) =>
      listDocuments(db, taskId).find(({ number }) => number === document.number)?.version_state,
  );
  if (known) return known;
  const saved = document.online!.abilities.version ? await save(session, document) : "none";
  const state = typeof saved === "string" ? saved : "saved";
  await session.save((db) =>
    updateDocument(db, taskId, document.number, {
      version_state: state,
      ...(typeof saved === "string"
        ? {}
        : {
            version_id: saved.versionId,
            version_at: Date.now(),
            restorable: Number(saved.restorable),
          }),
    }),
  );
  return state;
}

async function save(
  session: TaskSession,
  document: OpenDocument,
): Promise<SavedVersion | "failed" | "forbidden"> {
  const { account, ref } = document.online!;
  for (let tries = 1; tries <= MAX_TRIES; tries += 1) {
    await session.checkpoint();
    try {
      const { editing } = session.parts;
      return (await editing.saveVersion(account, ref, VERSION_NAME, session.hard)) ?? "failed";
    } catch (error) {
      session.hard.throwIfAborted();
      if (!(error instanceof ConnectorError)) throw error;
      if (error.code === "document-forbidden") return "forbidden";
      if (isAccountIssue(error.code)) throw toTaskStop(error, document.title);
    }
  }
  return "failed";
}

/** 平台的历史记录里会显示，所有能看历史的人都看得到，所以不写用户说的话。 */
const VERSION_NAME = "Mcode 修改之前";
