import {
  type AssistantPage,
  ConnectorError,
  type ConnectorIssue,
  type ConnectorIssueCode,
} from "@mcode/shared";
import type { EditingAccount, EditingAccountRef } from "#src/connectors/editing.js";
import type { EditableDocument } from "#src/connectors/editingData.js";
import { readAgain } from "./abort.js";
import { lastChangedAt } from "./ledgerStore.js";
import { isUsable, pageKey, registeredIn } from "./pageAccounts.js";
import type { AssistantParts } from "./parts.js";
import { rememberAccount, rememberedAccount } from "./settingsStore.js";

/** 同一个网址多久之内用上次问到的结果。 */
const KEPT_MS = 10 * 60_000;
const MAX_KEPT = 200;
const LOCATE_TIMEOUT_MS = 15_000;

type Unavailable = Extract<AssistantPage, { state: "unavailable" }>;
type Reason = Unavailable["reason"];
type Ready = Extract<AssistantPage, { state: "ready" }>["document"];

/** 没有列出来的是登录过期、断网、限流这些，过一会儿可能就好。 */
const REASONS: Partial<Record<ConnectorIssueCode, Reason>> = {
  "link-unsupported": "not-a-document",
  "document-unsupported": "unsupported",
  "document-forbidden": "no-access",
  "document-restricted": "restricted",
  "blocked-by-admin": "blocked-by-admin",
  "document-removed": "unrecognized",
  "source-not-found": "unrecognized",
  "not-found": "unrecognized",
};

/** 账号、网络、公司的设置，不是这一篇的问题：原因也交给界面。 */
const KEEPS_ISSUE: ReadonlySet<Reason> = new Set(["failed", "blocked-by-admin"]);

/** 只有这两种过几分钟再问也一样。没有权限、禁止复制、已经删除都可能刚刚被改好，留着的话用户点“重试”也没有用。 */
const SETTLED: ReadonlySet<Reason> = new Set(["not-a-document", "unsupported"]);

/** 一个账号去问平台的结果。 */
type Asked =
  | { account: EditingAccountRef; document: EditableDocument }
  | { account: EditingAccountRef; reason: Reason; issue: ConnectorIssue };

/** 网页停在的地址是哪篇文档。只按平台给的编号对，不按网址相似去猜。 */
export class PageLookup {
  private readonly kept = new Map<string, { at: number; asked: Promise<Asked[]> }>();

  constructor(private readonly parts: AssistantParts) {}

  async resolve(url: string, wanted: string | null): Promise<AssistantPage> {
    const { database, editing, remoteIndex } = this.parts;
    const found = editing.recognize(url);
    if (!found) {
      const page = unavailable("not-a-document", null);
      const known = await remoteIndex.findByUrl(url);
      if (!known?.remote) return page;
      const { connector, accountId } = known.remote;
      return {
        ...page,
        reference: { libraryId: known.id, title: known.title, connector, accountId },
      };
    }
    const { connector, remoteId } = found;
    if (found.published) return unavailable("published", connector);
    const accounts = (await editing.accounts()).filter(
      (account) => account.connector === connector,
    );
    if (accounts.length === 0) return unavailable("not-connected", connector);
    const key = pageKey(url, remoteId);
    const chosen =
      wanted ?? (await database.read((db) => rememberedAccount(db, connector, key), null));
    const registered = remoteId
      ? await this.registered(connector, remoteId, accounts, chosen)
      : null;
    if (registered) return registered;

    const problem = problemOf(accounts);
    if (problem) return { ...unavailable("failed", connector, problem), ...neededBy(accounts) };
    const usable = accounts.filter(isUsable);
    const candidates = usable.filter(({ accountId }) => accountId === chosen);
    const asked = await this.ask(url, candidates.length > 0 ? candidates : usable);
    const opened = asked.flatMap((result) => ("document" in result ? [result] : []));
    const [only] = opened;
    if (opened.length > 1)
      return {
        state: "choose-account",
        connector,
        accountIds: opened.map(({ account }) => account.accountId),
      };
    if (!only) return failureOf(asked, connector);
    const { account, document } = only;
    if (document.restricted) return unavailable("restricted", connector);
    if (account.accountId !== chosen || wanted)
      await database.create((db) => rememberAccount(db, account, key, Date.now()));
    const libraryId = await this.libraryIdOf(account, document.remoteId);
    const { kind, title, url: address } = document;
    return this.ready({ ...account, kind, title, url: address, libraryId }, document);
  }

  /** 资料库里登记过的不联网。返回 null 是没有登记过，或用户选的账号没有登记。 */
  private async registered(
    connector: string,
    remoteId: string,
    accounts: readonly EditingAccount[],
    chosen: string | null,
  ): Promise<AssistantPage | null> {
    const { editing, remoteIndex } = this.parts;
    const known = await registeredIn(remoteIndex, { connector, remoteId }, accounts);
    const matching = chosen ? known.filter(({ accountId }) => accountId === chosen) : known;
    const [first] = matching;
    if (!first) return null;
    if (matching.length > 1)
      return {
        state: "choose-account",
        connector,
        accountIds: matching.map(({ accountId }) => accountId),
      };
    const { accountId, document } = first;
    const ref = (await remoteIndex.locate([document.id])).get(document.id);
    const kind = ref ? editing.kindOf(connector, ref) : null;
    if (!ref || !kind || !document.sourceUrl) return unavailable("unsupported", connector);
    const { title, sourceUrl: url, id: libraryId } = document;
    return this.ready({ connector, accountId, kind, title, url, libraryId }, ref);
  }

  private async ready(
    document: Ready,
    known: Pick<EditableDocument, "remoteId"> & Partial<Pick<EditableDocument, "canEdit">>,
  ): Promise<AssistantPage> {
    const changedAt = await this.parts.database.read(
      (db) => lastChangedAt(db, document.connector, known.remoteId),
      null,
    );
    return { state: "ready", document, canEdit: known.canEdit ?? "unknown", changedAt };
  }

  private async libraryIdOf(account: EditingAccountRef, remoteId: string): Promise<string | null> {
    const { connector, accountId } = account;
    const found = await this.parts.remoteIndex.find({ connector, remoteId });
    return found.find((entry) => entry.accountId === accountId)?.document.id ?? null;
  }

  /** 几个账号各问一次。问到一半又来问同一个网址的，等同一次的结果；没问成的不留。 */
  private ask(url: string, accounts: readonly EditingAccount[]): Promise<Asked[]> {
    const now = Date.now();
    const key = [url, ...accounts.map(({ accountId }) => accountId)].join(" ");
    const known = this.kept.get(key);
    if (known && Math.abs(now - known.at) <= KEPT_MS) return known.asked;
    const asked = Promise.all(accounts.map((account) => this.locate(url, account)));
    this.kept.delete(key);
    this.kept.set(key, { at: now, asked });
    for (const oldest of this.kept.keys()) {
      if (this.kept.size <= MAX_KEPT) break;
      this.kept.delete(oldest);
    }
    const forget = () => {
      if (this.kept.get(key)?.asked === asked) this.kept.delete(key);
    };
    const isSettled = (result: Asked) =>
      "reason" in result ? SETTLED.has(result.reason) : !result.document.restricted;
    asked.then((results) => {
      if (!results.every(isSettled)) forget();
    }, forget);
    return asked;
  }

  private async locate(url: string, { connector, accountId }: EditingAccount): Promise<Asked> {
    const account = { connector, accountId };
    try {
      const limit = AbortSignal.timeout(LOCATE_TIMEOUT_MS);
      const document = await readAgain(limit, () =>
        this.parts.editing.read(account, limit, (reading, signal) => reading.locate(url, signal)),
      );
      return { account, document };
    } catch (error) {
      const known = error instanceof ConnectorError ? error : new ConnectorError("offline");
      return { account, reason: REASONS[known.code] ?? "failed", issue: known.toIssue() };
    }
  }
}

/** 有账号，但一个都用不了：没登录，或没有授权读文档。 */
function problemOf(accounts: readonly EditingAccount[]): ConnectorIssue | null {
  if (accounts.some(isUsable)) return null;
  return { code: accounts.some(({ signedIn }) => signedIn) ? "permission-missing" : "signed-out" };
}

/** 只有一个登录着的账号时，知道该请用户补它的哪几项；等管理员审核的，再授权一次没有用。 */
function neededBy(accounts: readonly EditingAccount[]): Pick<Unavailable, "needs"> {
  const [only, ...others] = accounts.filter(({ signedIn }) => signedIn);
  if (!only || others.length > 0 || only.documents.state === "pending-review") return {};
  return { needs: { accountId: only.accountId, grants: only.documents.grants } };
}

/** 有一个账号没问成时，不能说没有权限。 */
function failureOf(asked: readonly Asked[], connector: string): Unavailable {
  const failures = asked.flatMap((result) => ("reason" in result ? [result] : []));
  const order: readonly Reason[] = [
    "failed",
    "blocked-by-admin",
    "no-access",
    "restricted",
    "unsupported",
  ];
  const worst =
    order.flatMap((reason) => failures.find((failure) => failure.reason === reason) ?? [])[0] ??
    failures[0];
  if (!worst) return unavailable("unrecognized", connector);
  const { reason, issue } = worst;
  return unavailable(reason, connector, KEEPS_ISSUE.has(reason) ? issue : null);
}

const unavailable = (
  reason: Reason,
  connector: string | null,
  issue: ConnectorIssue | null = null,
): Unavailable => ({ state: "unavailable", reason, connector, issue });
