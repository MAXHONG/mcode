import {
  ASSISTANT_LIMITS,
  ConnectorError,
  type ConnectorIssueCode,
  type EditableKind,
  type LibraryDocument,
} from "@mcode/shared";
import type { EditingAccountRef } from "#src/connectors/editing.js";
import type { ConnectorDocumentRef, EditableDocument } from "#src/connectors/editingData.js";
import { readAgain } from "./abort.js";
import type { OpenDocument } from "./documentBook.js";
import {
  type DocumentRow,
  insertDocument,
  listDocuments,
  listNamed,
  type NamedDocument,
  type NewDocument,
  noteNamedOpened,
} from "./documentStore.js";
import { plainRef } from "./labels.js";
import { clipText } from "./resultText.js";
import type { TaskSession } from "./taskSession.js";
import { DocumentFailed, isDocumentIssue, toTaskStop, toWriteFailure } from "./taskStop.js";
import { ToolInputError } from "./toolInput.js";

const SHEET_FORMATS: ReadonlySet<LibraryDocument["format"]> = new Set(["xlsx", "csv"]);

const kindOfFile = ({ format }: Pick<LibraryDocument, "format">): EditableKind =>
  SHEET_FORMATS.has(format) ? "sheet" : "text";

/** 用户点名、但打不开的，告诉模型和用户为什么。 */
export interface Unopened {
  reason: ConnectorIssueCode | "too-many";
  /** 不知道叫什么时为 null。 */
  title: string | null;
}

/** 打开任务里的文档。编号按打开的先后，打开以后不变。 */
export class DocumentAccess {
  constructor(private readonly session: TaskSession) {}

  /** 点名的里面还没有打开的都打开；账号、网络的问题会停下任务。 */
  async openNamed(): Promise<Unopened[]> {
    const { session } = this;
    const named = await session.read((db) => listNamed(db, session.taskId));
    const unopened: Unopened[] = [];
    for (const entry of named) {
      if (entry.document !== null) continue;
      session.soft.throwIfAborted();
      try {
        const opened = await this.openOne(entry);
        await session.save((db) =>
          noteNamedOpened(db, session.taskId, entry.position, opened.number),
        );
      } catch (error) {
        const isFull = error instanceof ToolInputError;
        if (!isFull && !(error instanceof ConnectorError)) throw error;
        const title = await this.titleOf(entry);
        if (isFull) unopened.push({ reason: "too-many", title });
        else if (isDocumentIssue(error)) unopened.push({ reason: error.code, title });
        else throw toTaskStop(error, title, (await this.accountOf(entry)) ?? undefined);
      }
    }
    return unopened;
  }

  /** 任务里已经有的一篇。重启以后重新问一次能不能改。 */
  async get(number: number): Promise<OpenDocument> {
    const { session } = this;
    const { documents } = session.memory.book;
    const known = documents.get(number);
    if (known) return known;
    const row = await session.read((db) =>
      listDocuments(db, session.taskId).find((document) => document.number === number),
    );
    if (!row) throw new ToolInputError(`没有文档 ${number}。`);
    const ref = remoteOf(row);
    const opened = ref
      ? toOpen(row.number, row.library_id, ref.account, await this.inspect(ref.account, ref.ref))
      : toSource(row.number, row.title, row.kind, row.library_id);
    documents.set(number, opened);
    return opened;
  }

  /** 接下来要改的一篇。只和这一篇有关的问题抛 DocumentFailed，其余的停下任务。 */
  async toWrite(number: number): Promise<OpenDocument> {
    try {
      const document = await this.get(number);
      if (document.online) return document;
    } catch (error) {
      const row = await this.findRow((candidate) => candidate.number === number);
      throw toWriteFailure(error, row?.title ?? null);
    }
    throw new DocumentFailed(new ConnectorError("document-unsupported"));
  }

  /** 资料库里找到的一篇，打开当资料读。 */
  async openSource(document: LibraryDocument): Promise<OpenDocument> {
    const known = await this.findRow(({ library_id: libraryId }) => libraryId === document.id);
    if (known) return this.get(known.number);
    const kind = kindOfFile(document);
    return this.add(
      {
        connector: document.remote?.connector ?? null,
        account_id: document.remote?.accountId ?? null,
        remote_id: null,
        remote_type: null,
        url: document.sourceUrl,
        kind,
        title: document.title,
        library_id: document.id,
        role: "source",
        comment_grant: null,
      },
      (number) => toSource(number, document.title, kind, document.id),
    );
  }

  /** 用户用名字提到、现在只能读的几篇里，能加进来改的；已经能改的、改不了的不算。 */
  async addable(labels: readonly string[]): Promise<Array<{ libraryId: string; title: string }>> {
    const { memory, parts, taskId } = this.session;
    const rows = await this.session.read((db) => listDocuments(db, taskId));
    const targets = new Set(rows.flatMap((row) => (row.role === "target" ? [row.library_id] : [])));
    const added = new Map<string, { libraryId: string; title: string }>();
    for (const label of labels) {
      const wanted = plainRef(label).toUpperCase();
      const row = rows.find(({ number }) => String(number) === wanted);
      const libraryId = memory.book.found.get(wanted) ?? row?.library_id;
      if (!libraryId)
        throw new ToolInputError(`没有 ${clipText(wanted, 20)} 这份资料，先用 search_library 找。`);
      const document = await parts.catalog.getDocument(libraryId);
      const remote = (await parts.remoteIndex.locate([libraryId])).get(libraryId);
      const isEditable = remote && parts.editing.kindOf(remote.connector, remote) !== null;
      if (!document || !isEditable)
        throw new ToolInputError(
          `${clipText(wanted, 20)} 只能读，不能加进来改：不是在线文档，或者还不支持修改这一种。`,
        );
      if (targets.has(libraryId))
        throw new ToolInputError(`${clipText(wanted, 20)} 已经可以改了，直接列计划。`);
      added.set(libraryId, { libraryId, title: document.title });
    }
    return [...added.values()];
  }

  /** 还没有打开过的一篇叫什么，给用户看；资料库里没有登记过的不知道，不拿网址充数。 */
  private async titleOf({ library_id: id, connector, url }: NamedDocument): Promise<string | null> {
    const { catalog, editing, remoteIndex } = this.session.parts;
    if (id !== null) return (await catalog.getDocument(id))?.title ?? null;
    const remoteId = url === null ? null : editing.recognize(url)?.remoteId;
    if (!connector || !remoteId) return null;
    return (await remoteIndex.find({ connector, remoteId }))[0]?.document.title ?? null;
  }

  /** 点名的一篇用哪个账号打开；本机文件和不是在线文档的为 null。 */
  private async accountOf(named: NamedDocument): Promise<EditingAccountRef | null> {
    const { library_id: id, connector, account_id: accountId } = named;
    if (id === null) return connector && accountId ? { connector, accountId } : null;
    const remote = (await this.session.parts.remoteIndex.locate([id])).get(id);
    return remote ? { connector: remote.connector, accountId: remote.accountId } : null;
  }

  private async openOne(named: NamedDocument): Promise<OpenDocument> {
    const { editing, catalog, remoteIndex } = this.session.parts;
    if (named.library_id === null) {
      const account = { connector: named.connector!, accountId: named.account_id! };
      const url = named.url!;
      const { soft } = this.session;
      const found = await readAgain(soft, () =>
        editing.read(account, soft, (reading, signal) => reading.locate(url, signal)),
      );
      return this.addOnline(account, found);
    }
    const document = await catalog.getDocument(named.library_id);
    if (!document) throw new ConnectorError("not-found");
    const remote = (await remoteIndex.locate([document.id])).get(document.id);
    if (!remote || editing.kindOf(remote.connector, remote) === null)
      return this.openSource(document);
    const account = { connector: remote.connector, accountId: remote.accountId };
    return this.addOnline(
      account,
      await this.inspect(account, { remoteId: remote.remoteId, remoteType: remote.remoteType }),
    );
  }

  private inspect(account: EditingAccountRef, ref: ConnectorDocumentRef) {
    const { parts, soft } = this.session;
    return readAgain(soft, () =>
      parts.editing.read(account, soft, (reading, signal) => reading.inspect(ref, signal)),
    );
  }

  private async addOnline(
    account: EditingAccountRef,
    document: EditableDocument,
  ): Promise<OpenDocument> {
    const known = await this.findRow(
      (row) => row.connector === account.connector && row.remote_id === document.remoteId,
    );
    if (known) return this.get(known.number);
    const registered = await this.session.parts.remoteIndex.find({
      connector: account.connector,
      remoteId: document.remoteId,
    });
    const libraryId =
      registered.find(({ accountId }) => accountId === account.accountId)?.document.id ?? null;
    const { comments } = document.abilities;
    return this.add(
      {
        connector: account.connector,
        account_id: account.accountId,
        remote_id: document.remoteId,
        remote_type: document.remoteType,
        url: document.url,
        kind: document.kind,
        title: document.title,
        library_id: libraryId,
        role: "target",
        comment_grant: comments && (comments.needsGrant ? "comments" : "edit"),
      },
      (number) => toOpen(number, libraryId, account, document),
    );
  }

  private findRow(matches: (row: DocumentRow) => boolean): Promise<DocumentRow | undefined> {
    return this.session.read((db) => listDocuments(db, this.session.taskId).find(matches));
  }

  private async add(
    document: NewDocument,
    open: (number: number) => OpenDocument,
  ): Promise<OpenDocument> {
    const { session } = this;
    const number = await session.save((db) => {
      const count = listDocuments(db, session.taskId).length;
      if (count >= ASSISTANT_LIMITS.documents)
        throw new ToolInputError(
          `一次任务最多读 ${ASSISTANT_LIMITS.documents} 份文档，已经到了，不能再打开别的。`,
        );
      insertDocument(db, session.taskId, count + 1, document);
      return count + 1;
    });
    const opened = open(number);
    session.memory.book.documents.set(number, opened);
    return opened;
  }
}

export function remoteOf(
  row: DocumentRow,
): { account: EditingAccountRef; ref: ConnectorDocumentRef } | null {
  if (!row.connector || !row.account_id || !row.remote_id || !row.remote_type) return null;
  return {
    account: { connector: row.connector, accountId: row.account_id },
    ref: { remoteId: row.remote_id, remoteType: row.remote_type },
  };
}

function toOpen(
  number: number,
  libraryId: string | null,
  account: EditingAccountRef,
  document: EditableDocument,
): OpenDocument {
  return {
    number,
    title: document.title,
    kind: document.kind,
    libraryId,
    online: {
      account,
      ref: { remoteId: document.remoteId, remoteType: document.remoteType },
      abilities: document.abilities,
      canEdit: document.canEdit,
      canComment: document.canComment,
      restricted: document.restricted ?? false,
    },
  };
}

const toSource = (
  number: number,
  title: string,
  kind: EditableKind,
  libraryId: string | null,
): OpenDocument => ({ number, title, kind, libraryId, online: null });
