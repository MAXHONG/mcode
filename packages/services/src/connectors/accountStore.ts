import { createHash, randomUUID } from "node:crypto";
import {
  ConnectorError,
  type ConnectorGrantState,
  type ConnectorIssue,
  type ConnectorMessagesState,
  plainLabel,
} from "@mcode/shared";
import type { ConnectorsDb } from "./database.js";
import type { ConnectorIdentity } from "./driver.js";

const MAX_NAME_CHARS = 100;

/** 见 migrations.ts 里的说明。 */
export type AccountState = "signed-in" | "expired" | "signed-out" | "removed";

export interface AccountRow {
  id: string;
  connector_id: string;
  identity_digest: string | null;
  name: string | null;
  organization: string | null;
  state: AccountState;
  paused: number;
  platform_search: number;
  monthly_budget: number | null;
  grants: string;
  issue: string | null;
  /** 登录、退出时加一；别的进程据此关掉用旧凭证打开的会话。 */
  credential_revision: number;
  /** 凭据文件里可能还有这个账号的凭证。 */
  credential_stored: number;
  sync_requested_at: number | null;
  /** all：全部来源；new：只列还没有列过的。 */
  sync_request: SyncRequest | null;
  sync_started_at: number | null;
  sync_source_id: string | null;
  sync_failures: number;
  /** 上次完整同步用了多少次接口，用来估计本月还够不够。 */
  sync_calls: number;
  synced_at: number | null;
  next_sync_at: number | null;
  /** 负责的进程写的；它退出后不再更新，要和租约一起看。 */
  messages_state: ConnectorMessagesState["receiving"];
  messages_issue: string | null;
  messages_checked_at: number | null;
  messages_failures: number;
  next_messages_at: number | null;
  /** 最近一次有人在看收件箱，任何进程都会写。 */
  watched_at: number | null;
  /** 1：第一次连接还没有替用户选过知识库，补上“列出知识库”以后要选。 */
  sources_pending: number;
  created_at: number;
  updated_at: number;
}

export type SyncRequest = "all" | "new";

export function listAccounts(db: ConnectorsDb): AccountRow[] {
  return db
    .prepare("SELECT * FROM accounts ORDER BY created_at, rowid")
    .all() as unknown as AccountRow[];
}

/** 有账号的连接器。移除过的不算。 */
export function listConnectorsInUse(db: ConnectorsDb): string[] {
  return db
    .prepare("SELECT DISTINCT connector_id AS id FROM accounts WHERE state != 'removed'")
    .all()
    .map(({ id }) => String(id));
}

export function getAccount(db: ConnectorsDb, id: string): AccountRow | null {
  const row = db.prepare("SELECT * FROM accounts WHERE id = ?").get(id);
  return (row as unknown as AccountRow | undefined) ?? null;
}

/** 移除过的账号对用户来说就是不存在。 */
export function requireAccount(db: ConnectorsDb, id: string): AccountRow {
  const row = getAccount(db, id);
  if (!row || row.state === "removed") throw new ConnectorError("not-found");
  return row;
}

export function requireSignedIn(db: ConnectorsDb, id: string): AccountRow {
  const row = requireAccount(db, id);
  if (row.state !== "signed-in") throw new ConnectorError("signed-out");
  return row;
}

/**
 * 平台的本人标识只存摘要，用来认回同一个人。姓名和组织要显示在账号卡片上，存的是原文，移除账号时
 * 清空。带上连接器 id，不同产品的相同标识不会撞在一起。
 */
export function identityDigest(connectorId: string, key: string): string {
  return createHash("sha256").update(`${connectorId}\0${key}`).digest("hex");
}

/**
 * 决定这次登录归哪个账号，返回账号 id。只登记一行，还没有登录：凭证落盘之后才改成 signed-in。
 * 平台没有给出身份标识（digest 为 null）时：重新登录沿用原账号，第一次连接算新账号。
 */
export function resolveAccount(
  db: ConnectorsDb,
  login: { connectorId: string; accountId: string | null; digest: string | null },
  now: number,
): string {
  const owner = login.digest
    ? (db
        .prepare("SELECT id FROM accounts WHERE connector_id = ? AND identity_digest = ?")
        .get(login.connectorId, login.digest) as { id: string } | undefined)
    : undefined;
  if (login.accountId !== null) {
    const row = getAccount(db, login.accountId);
    if (!row || row.connector_id !== login.connectorId) throw new ConnectorError("not-found");
    const known = row.identity_digest;
    // 原账号以前没有标识，而这个人已经是另一个账号，同样不能写进来。
    if ((login.digest && known && known !== login.digest) || (owner && owner.id !== row.id))
      throw new ConnectorError("account-mismatch");
    return row.id;
  }
  if (owner) return owner.id;
  const id = randomUUID();
  db.prepare(
    `INSERT INTO accounts (id, connector_id, identity_digest, state, created_at, updated_at)
    VALUES (:id, :connectorId, :digest, 'removed', :now, :now)`,
  ).run({ id, connectorId: login.connectorId, digest: login.digest, now });
  return id;
}

/** 写凭证之前先记一笔：中途退出时，以后能发现并清掉没人用的凭证。 */
export function markCredentialStored(db: ConnectorsDb, id: string, now: number): void {
  db.prepare("UPDATE accounts SET credential_stored = 1, updated_at = ? WHERE id = ?").run(now, id);
}

/** 自动选过，或用户自己加过、改过、删过来源以后就清掉：再自动选会把用户不要的加回来。 */
export function setSourcesPending(db: ConnectorsDb, id: string, pending: boolean): void {
  db.prepare("UPDATE accounts SET sources_pending = ? WHERE id = ?").run(Number(pending), id);
}

/** 用户退出或移除了；登录还没有完成的也是这样。 */
export function hasEnded(row: AccountRow): boolean {
  return row.state === "signed-out" || row.state === "removed";
}

/** 已经退出、却还留着凭证的账号：删除时出过错，或删到一半程序退出了。 */
export function hasLeftoverCredential(row: AccountRow, before: number): boolean {
  // 正在登录的账号在凭证落盘之后才改状态，刚动过的先不碰。
  return hasEnded(row) && row.credential_stored === 1 && row.updated_at <= before;
}

export function markCredentialDeleted(db: ConnectorsDb, id: string): void {
  db.prepare(
    `UPDATE accounts SET credential_stored = 0
    WHERE id = ? AND state IN ('signed-out', 'removed')`,
  ).run(id);
}

/** 返回新的 credential_revision。 */
export function completeSignIn(
  db: ConnectorsDb,
  id: string,
  login: {
    digest: string | null;
    identity: ConnectorIdentity;
    /** 用户这次勾选的。 */
    requested: readonly string[];
    grants: readonly ConnectorGrantState[];
    /** 这次也申请收消息。没有申请的，以前被管理员拦下的原因还留着。 */
    messages: boolean;
  },
  now: number,
): number {
  const row = getAccount(db, id);
  if (!row) throw new ConnectorError("not-found");
  const signedIn = row.state === "signed-in";
  const grants = mergeGrants(signedIn ? readGrants(row) : [], login.grants, login.requested);
  const blocked =
    signedIn && !login.messages && readMessagesIssue(row)?.code === "blocked-by-admin";
  // credential_stored 要再写一次：存凭证的时候用户正好点了退出，退出会把它清掉，以后退出就不删凭证了。
  db.prepare(
    `UPDATE accounts SET state = 'signed-in', issue = NULL, sync_failures = 0,
      messages_issue = :messagesIssue, messages_failures = 0, next_messages_at = NULL,
      identity_digest = COALESCE(identity_digest, :digest),
      name = COALESCE(:name, name), organization = COALESCE(:organization, organization),
      created_at = CASE state WHEN 'removed' THEN :now ELSE created_at END,
      grants = :grants, credential_revision = credential_revision + 1,
      credential_stored = 1, sync_requested_at = :now, sync_request = 'all', updated_at = :now
    WHERE id = :id`,
  ).run({
    id,
    digest: login.digest,
    name: labelOf(login.identity.name),
    organization: labelOf(login.identity.organization),
    grants: JSON.stringify(grants),
    messagesIssue: blocked ? row.messages_issue : null,
    now,
  });
  return row.credential_revision + 1;
}

/**
 * 开启收消息时被管理员拦下：记下原因，重启以后收件箱里还能写明，也还有可以转发给管理员的话。凭证没有变，
 * 不算换过登录。
 */
export function recordMessagesBlocked(
  db: ConnectorsDb,
  id: string,
  requested: readonly string[],
  issue: ConnectorIssue,
  now: number,
): void {
  const row = getAccount(db, id);
  if (row?.state !== "signed-in") return;
  db.prepare(
    "UPDATE accounts SET grants = :grants, messages_issue = :issue, updated_at = :now WHERE id = :id",
  ).run({
    id,
    grants: JSON.stringify(mergeGrants(readGrants(row), [], requested)),
    issue: JSON.stringify(issue),
    now,
  });
}

/** 平台给的名字；只剩看不见的字符时当作没有给。 */
function labelOf(value: string | null): string | null {
  return (value && plainLabel(value, MAX_NAME_CHARS)) || null;
}

/** 退出登录或移除。已经是这个状态时也一样处理，可以重复调用。 */
export function endAccount(
  db: ConnectorsDb,
  id: string,
  state: "signed-out" | "removed",
  now: number,
): void {
  // 移除后再次连接应该像新账号一样，不带着以前的设置；姓名和组织也不留在库里。
  const reset =
    state === "removed"
      ? `, paused = 0, platform_search = 1, monthly_budget = NULL, name = NULL,
        organization = NULL, messages_checked_at = NULL`
      : "";
  // 退出后记住原来勾选了哪些授权，没拿到的也算，重新登录时照样申请；否则会悄悄少掉几项。
  const row = getAccount(db, id);
  const grants: ConnectorGrantState[] =
    state === "removed" || !row
      ? []
      : readGrants(row).map((grant) => ({ id: grant.id, state: "expired" }));
  db.prepare(
    `UPDATE accounts SET state = :state, issue = NULL, grants = :grants,
      credential_revision = credential_revision + 1,
      sync_requested_at = NULL, sync_request = NULL, next_sync_at = NULL, synced_at = NULL,
      messages_state = 'stopped', messages_issue = NULL, messages_failures = 0,
      next_messages_at = NULL, sources_pending = 0,
      updated_at = :now${reset}
    WHERE id = :id`,
  ).run({ id, state, grants: JSON.stringify(grants), now });
}

/** 平台明确说登录失效。期间已经重新登录的不受影响。 */
export function expireAccount(
  db: ConnectorsDb,
  id: string,
  revision: number,
  now: number,
): boolean {
  const updated = db
    .prepare(
      `UPDATE accounts SET state = 'expired', issue = :issue, next_sync_at = NULL,
        sync_requested_at = NULL, sync_request = NULL,
        messages_state = 'stopped', messages_issue = NULL, updated_at = :now
      WHERE id = :id AND state = 'signed-in' AND credential_revision = :revision`,
    )
    .run({ id, revision, now, issue: JSON.stringify({ code: "signed-out" }) });
  return updated.changes === 1;
}

/** 平台要求等一等：打开原文时发现的，后台同步也要跟着等。 */
export function holdAccount(
  db: ConnectorsDb,
  id: string,
  revision: number,
  issue: ConnectorIssue & { retryAt: number },
  now: number,
): void {
  db.prepare(
    `UPDATE accounts SET issue = :issue, next_sync_at = MAX(COALESCE(next_sync_at, 0), :retryAt),
      updated_at = :now
    WHERE id = :id AND state = 'signed-in' AND credential_revision = :revision`,
  ).run({ id, revision, now, issue: JSON.stringify(issue), retryAt: issue.retryAt });
}

/** restored 是恢复了的几项：以前因为它们读不到的，可以马上再试。 */
export function recordGrants(
  db: ConnectorsDb,
  id: string,
  revision: number,
  states: readonly ConnectorGrantState[],
  now: number,
): { changed: boolean; restored: string[] } {
  const unchanged = { changed: false, restored: [] };
  const row = getAccount(db, id);
  if (!row || row.state !== "signed-in" || row.credential_revision !== revision) return unchanged;
  const grants = JSON.stringify(mergeGrants(readGrants(row), states));
  if (grants === row.grants) return unchanged;
  const before = new Map(readGrants(row).map((grant) => [grant.id, grant.state]));
  db.prepare("UPDATE accounts SET grants = :grants, updated_at = :now WHERE id = :id").run({
    id,
    grants,
    now,
  });
  const restored = states.filter(
    ({ id: grant, state }) => state === "granted" && before.get(grant) !== "granted",
  );
  return { changed: true, restored: restored.map((grant) => grant.id) };
}

export function pauseAccount(db: ConnectorsDb, id: string, paused: boolean, now: number): void {
  // 停用后没有人再去试，断网之类的提示会一直留着，因此清掉。
  db.prepare(
    `UPDATE accounts SET paused = :paused, issue = CASE :paused WHEN 1 THEN NULL ELSE issue END,
      messages_issue = CASE :paused WHEN 1 THEN NULL ELSE messages_issue END,
      sync_failures = 0, messages_failures = 0, updated_at = :now
    WHERE id = :id`,
  ).run({ id, paused: Number(paused), now });
}

export function setPlatformSearch(db: ConnectorsDb, id: string, enabled: boolean): void {
  db.prepare("UPDATE accounts SET platform_search = ? WHERE id = ?").run(Number(enabled), id);
}

/** 放宽上限后不用等到原来推迟的时间。 */
export function setMonthlyBudget(
  db: ConnectorsDb,
  id: string,
  calls: number | null,
  latestSyncAt: number,
): void {
  const row = requireAccount(db, id);
  const overBudget = readIssue(row)?.detail === BUDGET_DETAIL;
  db.prepare(
    `UPDATE accounts SET monthly_budget = :calls, issue = :issue,
      next_sync_at = MIN(next_sync_at, :latestSyncAt)
    WHERE id = :id`,
  ).run({ id, calls, latestSyncAt, issue: overBudget ? null : row.issue });
  if (readMessagesIssue(row)?.detail === BUDGET_DETAIL) resumeMessages(db, id);
}

/**
 * 连接器又能用了，或者换了版本：因为它停下、出错的账号马上继续，不等原来安排的时间。没有写原因的
 * 失败是个别来源没列成，也马上再试一次。
 */
export function resumeConnector(db: ConnectorsDb, connectorId: string): void {
  db.prepare(
    `UPDATE accounts SET issue = NULL, sync_failures = 0, next_sync_at = NULL
    WHERE connector_id = ? AND (issue ->> '$.code' IN ('connector-disabled', 'connector-failed')
      OR (issue IS NULL AND sync_failures > 0))`,
  ).run(connectorId);
  db.prepare(
    `UPDATE accounts SET messages_issue = NULL, messages_failures = 0, next_messages_at = NULL
    WHERE connector_id = ?
      AND messages_issue ->> '$.code' IN ('connector-disabled', 'connector-failed')`,
  ).run(connectorId);
}

/** 停下来的原因没有了，马上再收，不等原来安排的时间。 */
export function resumeMessages(db: ConnectorsDb, id: string): void {
  db.prepare(
    `UPDATE accounts SET messages_issue = NULL, messages_failures = 0, next_messages_at = NULL
    WHERE id = ?`,
  ).run(id);
}

export function requestSync(db: ConnectorsDb, id: string, request: SyncRequest, now: number): void {
  db.prepare(
    `UPDATE accounts SET sync_requested_at = :now,
      sync_request = CASE sync_request WHEN 'all' THEN 'all' ELSE :request END
    WHERE id = :id`,
  ).run({ id, request, now });
}

/** quota-exceeded 的 detail：到了用户自己设的上限，不是平台的限制；用户打开原文不受影响。 */
export const BUDGET_DETAIL = "budget";

export function readIssue(row: Pick<AccountRow, "issue">): ConnectorIssue | null {
  return parseIssue(row.issue);
}

export function readMessagesIssue(row: Pick<AccountRow, "messages_issue">): ConnectorIssue | null {
  return parseIssue(row.messages_issue);
}

function parseIssue(value: string | null): ConnectorIssue | null {
  return value ? (JSON.parse(value) as ConnectorIssue) : null;
}

/** 到了可以再试的时间就算过去了，不用等下一次同步来清除。 */
export function currentIssue(row: Pick<AccountRow, "issue">, now: number): ConnectorIssue | null {
  return unlessOver(readIssue(row), now);
}

export function currentMessagesIssue(
  row: Pick<AccountRow, "messages_issue">,
  now: number,
): ConnectorIssue | null {
  return unlessOver(readMessagesIssue(row), now);
}

function unlessOver(issue: ConnectorIssue | null, now: number): ConnectorIssue | null {
  const over = issue?.retryAt !== undefined && issue.retryAt <= now;
  return issue && over && isThrottled(issue) ? null : issue;
}

/** 要等到某个时间才有必要再试的：限流、额度用完，以及插件反复出错被停下。 */
export function isThrottled({ code, retryAt }: ConnectorIssue): boolean {
  if (code === "connector-disabled") return retryAt !== undefined;
  return code === "rate-limited" || code === "quota-exceeded";
}

export function readGrants(row: Pick<AccountRow, "grants">): ConnectorGrantState[] {
  return JSON.parse(row.grants) as ConnectorGrantState[];
}

/**
 * 只记用户勾选过、或平台确实给了的项。没有勾选的不记成 missing：grants.ts 靠它区分“没有选文档”
 * 和“选了文档但授权被收回”，前者一次文档接口都不能调用。
 */
function mergeGrants(
  held: readonly ConnectorGrantState[],
  states: readonly ConnectorGrantState[],
  requested: readonly string[] = [],
): ConnectorGrantState[] {
  const merged = new Map(held.map(({ id, state }) => [id, state]));
  for (const id of requested) if (!merged.has(id)) merged.set(id, "missing");
  for (const { id, state } of states)
    if (state !== "missing" || merged.has(id)) merged.set(id, state);
  return [...merged].map(([id, state]) => ({ id, state }));
}
