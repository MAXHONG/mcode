import { createHash, randomUUID } from "node:crypto";
import {
  ConnectorError,
  type ConnectorGrantState,
  type ConnectorIssue,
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
  created_at: number;
  updated_at: number;
}

export type SyncRequest = "all" | "new";

export function listAccounts(db: ConnectorsDb): AccountRow[] {
  return db
    .prepare("SELECT * FROM accounts ORDER BY created_at, rowid")
    .all() as unknown as AccountRow[];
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

/** 已经退出、却还留着凭证的账号：删除时出过错，或删到一半程序退出了。 */
export function hasLeftoverCredential(row: AccountRow, before: number): boolean {
  const ended = row.state === "signed-out" || row.state === "removed";
  // 正在登录的账号在凭证落盘之后才改状态，刚动过的先不碰。
  return ended && row.credential_stored === 1 && row.updated_at <= before;
}

export function markCredentialDeleted(db: ConnectorsDb, id: string): void {
  db.prepare(
    `UPDATE accounts SET credential_stored = 0
    WHERE id = ? AND state IN ('signed-out', 'removed')`,
  ).run(id);
}

export function completeSignIn(
  db: ConnectorsDb,
  id: string,
  login: {
    digest: string | null;
    identity: ConnectorIdentity;
    grants: readonly ConnectorGrantState[];
  },
  now: number,
): void {
  const row = getAccount(db, id);
  if (!row) throw new ConnectorError("not-found");
  const grants = row.state === "signed-in" ? mergeGrants(row, login.grants) : login.grants;
  db.prepare(
    `UPDATE accounts SET state = 'signed-in', issue = NULL, sync_failures = 0,
      identity_digest = COALESCE(identity_digest, :digest),
      name = COALESCE(:name, name), organization = COALESCE(:organization, organization),
      created_at = CASE state WHEN 'removed' THEN :now ELSE created_at END,
      grants = :grants, credential_revision = credential_revision + 1,
      sync_requested_at = :now, sync_request = 'all', updated_at = :now
    WHERE id = :id`,
  ).run({
    id,
    digest: login.digest,
    name: labelOf(login.identity.name),
    organization: labelOf(login.identity.organization),
    grants: JSON.stringify(grants),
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
        organization = NULL`
      : "";
  // 退出后记住原来有哪些授权，重新登录时照样申请；否则可选的那几项会悄悄少掉。
  const row = getAccount(db, id);
  const grants = state === "removed" || !row ? [] : endedGrants(row);
  db.prepare(
    `UPDATE accounts SET state = :state, issue = NULL, grants = :grants,
      credential_revision = credential_revision + 1,
      sync_requested_at = NULL, sync_request = NULL, next_sync_at = NULL, synced_at = NULL,
      updated_at = :now${reset}
    WHERE id = :id`,
  ).run({ id, state, grants: JSON.stringify(grants), now });
}

function endedGrants(row: Pick<AccountRow, "grants">): ConnectorGrantState[] {
  return readGrants(row)
    .filter(({ state }) => state !== "missing")
    .map(({ id }) => ({ id, state: "expired" }));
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
        sync_requested_at = NULL, sync_request = NULL, updated_at = :now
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

/** 返回有没有变化；restored 表示有一项恢复了，以前因为它读不到的文档可以再试。 */
export function recordGrants(
  db: ConnectorsDb,
  id: string,
  revision: number,
  states: readonly ConnectorGrantState[],
  now: number,
): { changed: boolean; restored: boolean } {
  const row = getAccount(db, id);
  const unchanged = { changed: false, restored: false };
  if (!row || row.state !== "signed-in" || row.credential_revision !== revision) return unchanged;
  const grants = JSON.stringify(mergeGrants(row, states));
  if (grants === row.grants) return unchanged;
  const before = new Map(readGrants(row).map((grant) => [grant.id, grant.state]));
  db.prepare("UPDATE accounts SET grants = :grants, updated_at = :now WHERE id = :id").run({
    id,
    grants,
    now,
  });
  const restored = states.some(
    ({ id: grant, state }) => state === "granted" && before.get(grant) !== "granted",
  );
  return { changed: true, restored };
}

export function pauseAccount(db: ConnectorsDb, id: string, paused: boolean, now: number): void {
  // 停用后没有人再去试，断网之类的提示会一直留着，因此清掉。
  db.prepare(
    `UPDATE accounts SET paused = :paused, issue = CASE :paused WHEN 1 THEN NULL ELSE issue END,
      sync_failures = 0, updated_at = :now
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
  return row.issue ? (JSON.parse(row.issue) as ConnectorIssue) : null;
}

/** 限流和额度到期就算过去了，不用等下一次同步来清除。 */
export function currentIssue(row: Pick<AccountRow, "issue">, now: number): ConnectorIssue | null {
  const issue = readIssue(row);
  const over = issue?.retryAt !== undefined && issue.retryAt <= now;
  return issue && over && isThrottled(issue) ? null : issue;
}

export function isThrottled(issue: ConnectorIssue): boolean {
  return issue.code === "rate-limited" || issue.code === "quota-exceeded";
}

export function readGrants(row: Pick<AccountRow, "grants">): ConnectorGrantState[] {
  return JSON.parse(row.grants) as ConnectorGrantState[];
}

function mergeGrants(
  row: Pick<AccountRow, "grants">,
  states: readonly ConnectorGrantState[],
): ConnectorGrantState[] {
  const merged = new Map(readGrants(row).map((grant) => [grant.id, grant]));
  for (const { id, state } of states) merged.set(id, { id, state });
  return [...merged.values()];
}
