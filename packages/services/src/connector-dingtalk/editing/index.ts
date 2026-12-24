import { ConnectorError, type EditableKind } from "@mcode/shared";
import type { ConnectorSessionContext } from "../../connectors/driver.js";
import type { ConnectorEditing } from "../../connectors/editing.js";
import { delay as realDelay } from "../../connectors/driverKit.js";
import type { ConnectorDocumentRef, EditableDocument } from "../../connectors/editingData.js";
import type { DingtalkDriverOptions } from "../contract.js";
import { agreedToEdit, EDIT_GRANT } from "../credentials.js";
import { NodeReader } from "../nodeReader.js";
import type { DingtalkNode } from "../nodes.js";
import { createOwnIdentity } from "../ownIdentity.js";
import type { ToolCaller } from "../toolCaller.js";
import { COMMENTS_SERVICE } from "../tools.js";
import { documentKind, editableKind } from "./documentKinds.js";
import { locateDocument } from "./locate.js";
import { type EditScope, type Send, sendWhileBusy } from "./scope.js";
import { decodeRequest } from "./stepKinds.js";
import { changesSince, prepareRestore, saveVersion } from "./versions.js";

/** 改钉钉文档。每一类文档怎么读、怎么改在各自的文件里，这里只分派，并守住写请求的出口。 */
export function createEditing(
  context: ConnectorSessionContext,
  caller: ToolCaller,
  delay: NonNullable<DingtalkDriverOptions["delay"]> = realDelay,
): ConnectorEditing {
  const nodes = new NodeReader(caller.call);
  const ownIdentity = createOwnIdentity(context, caller);

  const scopeOf = ({ remoteId }: ConnectorDocumentRef, signal: AbortSignal): EditScope => ({
    nodeId: remoteId,
    signal,
    logger: context.logger,
    read: (service, tool, args) =>
      caller.call(service, tool, args, { priority: "interactive", signal }),
    self: () => ownIdentity(signal),
    pause: (ms) => delay(ms, signal),
  });

  /** 钉钉的令牌本来就能改文档，用户没有在 Mcode 里同意过修改时，一个写请求都不能发。 */
  const requireAgreement = async () => {
    if (agreedToEdit(await context.secrets.read())) return;
    context.reportGrants([{ id: EDIT_GRANT, state: "missing" }]);
    throw new ConnectorError("permission-missing", { detail: EDIT_GRANT });
  };

  const sender = (permitted: () => Promise<boolean>, signal: AbortSignal): Send => {
    let used = false;
    return async (service, tool, args) => {
      if (used) throw new ConnectorError("internal");
      used = true;
      // 评论另有自己的授权，没有时拿不到令牌。
      if (service !== COMMENTS_SERVICE) await requireAgreement();
      return caller.write(service, tool, args, permitted, signal);
    };
  };

  return {
    locate: async (url, signal) =>
      describe(await locateDocument(nodes, url, { priority: "interactive", signal })),
    inspect: async ({ remoteId }, signal) =>
      describe(await nodes.resolve(remoteId, { priority: "interactive", signal })),
    outline: async (ref, signal) => kindOf(ref).outline(scopeOf(ref, signal)),
    blocks: async (ref, cursor, signal) => {
      const { blocks } = kindOf(ref);
      if (!blocks) throw new ConnectorError("invalid-request");
      return blocks(scopeOf(ref, signal), cursor);
    },
    rows: async (ref, input, signal) => {
      const { rows } = kindOf(ref);
      if (!rows) throw new ConnectorError("invalid-request");
      return rows(scopeOf(ref, signal), input);
    },
    comments: async (ref, input, signal) => kindOf(ref).comments(scopeOf(ref, signal), input),
    prepare: async (ref, change, signal) => kindOf(ref).prepare(scopeOf(ref, signal), change),
    apply: async (ref, step, permitted, signal) => {
      const { kind, body } = decodeRequest(step.request);
      const scope = scopeOf(ref, signal);
      return sendWhileBusy(scope, () =>
        kind.apply(scope, body, sender(permitted, signal), step.previous),
      );
    },
    check: async (ref, step, signal) => {
      const { kind, body } = decodeRequest(step.request);
      return kind.check(scopeOf(ref, signal), body, step);
    },
    prepareUndo: async (ref, step, signal) => {
      const { kind, body } = decodeRequest(step.request);
      return kind.undo(scopeOf(ref, signal), body, step);
    },
    saveVersion: async (ref, _name, signal) => {
      const kind = requireKind(ref);
      if (kind === "table") return null;
      const scope = scopeOf(ref, signal);
      const send: Send = async (...call) =>
        sendWhileBusy(scope, () => sender(async () => true, signal)(...call));
      return saveVersion(scope, kind, send);
    },
    changesSince: async (ref, versionId, signal) => changesSince(scopeOf(ref, signal), versionId),
    prepareRestore: async (ref, versionId, signal) =>
      prepareRestore(scopeOf(ref, signal), versionId),
  };
}

function requireKind({ remoteType }: Pick<ConnectorDocumentRef, "remoteType">): EditableKind {
  const kind = editableKind(remoteType);
  if (!kind) throw new ConnectorError("document-unsupported");
  return kind;
}

const kindOf = (ref: ConnectorDocumentRef) => documentKind(requireKind(ref));

function describe(node: DingtalkNode): EditableDocument {
  const kind = requireKind({ remoteType: node.extension });
  return {
    remoteId: node.id,
    remoteType: node.extension,
    kind,
    title: node.title,
    url: node.url ?? `https://alidocs.dingtalk.com/i/nodes/${node.id}`,
    // 钉钉没有接口能查，要到存版本或第一次写时才知道。
    canEdit: "unknown",
    canComment: "unknown",
    abilities: documentKind(kind).abilities,
  };
}
