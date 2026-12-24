import { ConnectorError, type ConnectorInitialSources } from "@mcode/shared";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { LibraryRemote, RemoteScope } from "#src/library/remote.js";
import { eachUntilAborted, untilAborted } from "./abort.js";
import type { AccountSessions } from "./accountSessions.js";
import { requestSync, requireSignedIn } from "./accountStore.js";
import type { ConnectorsDatabase } from "./database.js";
import type { ConnectorSourceOffer } from "./driver.js";
import { toConnectorError } from "./failure.js";
import { toCandidate } from "./sourceOffers.js";

/** 一次选太多，第一次同步要很久，也会把本月次数用光；其余的用户自己加。 */
const MAX_SOURCES = 20;
const MAX_PAGES = 10;
/** 用户在等结果，列不完的先用已经列到的。 */
const LISTING_TIMEOUT_MS = 20_000;

interface InitialSourcesDependencies {
  database: ConnectorsDatabase;
  library: LibraryRemote;
  sessions: AccountSessions;
  logger: ServiceLogger;
  /** 让负责同步的进程马上开始。 */
  onAdded(): void;
}

/** 列得出名字、却打不开：多半是列知识库的那一项选了另一个组织。 */
const UNREADABLE: ReadonlySet<ConnectorError["code"]> = new Set([
  "document-forbidden",
  "source-not-found",
]);

/**
 * unverified 表示几项授权可能不是同一个人或同一个组织的：除了本人的，都先试着列一页，打不开的不选。
 * signal 在退出程序时中止。除了“我的文档”这类本人的，账号已经有别的来源，或连接器没有推荐别的来源时返回
 * null，由用户自己选。
 */
export type ChooseInitialSources = (
  account: { connector: string; accountId: string },
  unverified: boolean,
  signal: AbortSignal,
) => Promise<ConnectorInitialSources | null>;

/**
 * 第一次连接成功、或第一次登录停在半路后来做完时，自动选来源：驱动推荐的里面，先选本人的，其余按平台给的顺序。
 * 没列完、没加成都不算登录失败，如实写进结果。
 */
export function createInitialSources(deps: InitialSourcesDependencies): ChooseInitialSources {
  const { database, library, sessions, logger } = deps;

  return async (account, unverified, closing) => {
    const { accountId } = account;
    const scopes = await library.listScopes();
    const syncing = scopes.filter(
      (scope) => scope.connector === account.connector && scope.accountId === accountId,
    );
    if (syncing.length > 0 && !(await isAllOwn(accountId, syncing))) return null;

    const deadline = AbortSignal.timeout(LISTING_TIMEOUT_MS);
    const signal = AbortSignal.any([closing, deadline]);
    const failureOf = (error: unknown, operation: string) =>
      deadline.aborted ? new ConnectorError("offline") : toConnectorError(error, operation, logger);
    const listing = await listSuggested(accountId, signal, failureOf);
    const candidates = listing.offers
      .map((offer) => toCandidate(offer, scopes, account))
      .filter((candidate) => !candidate.added);
    if (candidates.length === 0 && !listing.issue) return null;
    const chosen = candidates
      // 另一个账号已经在同步的，再加一次会把里面的文档登记两份。
      .filter((candidate) => candidate.name && candidate.addedByAccountId === null)
      .slice(0, MAX_SOURCES);
    const personal = new Set(listing.offers.filter((o) => o.personal).map((o) => o.remoteId));
    let added = 0;
    let { issue } = listing;
    try {
      for (const { remoteId, name, url } of chosen) {
        closing.throwIfAborted();
        if (
          unverified &&
          !personal.has(remoteId) &&
          !(await canRead(accountId, remoteId, signal))
        ) {
          issue ??= new ConnectorError("document-forbidden");
          continue;
        }
        // 列来源的这几秒里，用户可能退出或移除了账号。
        await database.read((db) => requireSignedIn(db, accountId), null);
        await library.addScope({ ...account, remoteId, name, url, readPolicy: "auto" });
        added++;
      }
    } catch (error) {
      issue = failureOf(error, "add-initial-sources");
    }
    if (added > 0) {
      await database.write((db) => requestSync(db, accountId, "new", Date.now()), undefined);
      deps.onAdded();
    }
    logger.info(undefined, "connector initial sources chosen", {
      connector: account.connector,
      account: accountId,
      added,
      left: candidates.length - added,
      ...(issue ? { code: issue.code } : {}),
    });
    return {
      added,
      left: candidates.length - added,
      more: listing.more,
      issue: issue?.toIssue() ?? null,
    };
  };

  /** 只有不用列就知道的几处，例如“我的文档”：第一次登录停在半路时自动加的，别的还没有选过。 */
  async function isAllOwn(accountId: string, syncing: readonly RemoteScope[]): Promise<boolean> {
    const own = await sessions.documents(accountId, async ({ ownSources = [] }) =>
      ownSources.map(({ remoteId }) => remoteId),
    );
    return syncing.every(({ remoteId }) => own.includes(remoteId));
  }

  /** 本人的排在前面，其余按平台给的顺序。列到一半出错时，前面列到的照样给出。 */
  async function listSuggested(
    accountId: string,
    signal: AbortSignal,
    failureOf: (error: unknown, operation: string) => ConnectorError,
  ): Promise<{ offers: ConnectorSourceOffer[]; more: boolean; issue: ConnectorError | null }> {
    const offers = new Map<string, ConnectorSourceOffer>();
    const add = (items: readonly ConnectorSourceOffer[]) => {
      for (const offer of items) if (offer.suggested) offers.set(offer.remoteId, offer);
    };
    let cursor: string | null = null;
    let more = true;
    let issue: ConnectorError | null = null;
    try {
      for (let page = 0; more && page < MAX_PAGES; page++) {
        const { items, nextCursor } = await untilAborted(
          sessions.documents(accountId, (documents) => {
            add(documents.ownSources ?? []);
            return documents.listSources(cursor, signal);
          }),
          signal,
        );
        add(items);
        cursor = nextCursor;
        more = cursor !== null;
      }
    } catch (error) {
      issue = failureOf(error, "list-initial-sources");
    }
    const all = [...offers.values()];
    const own = all.filter((offer) => offer.personal);
    return { offers: [...own, ...all.filter((offer) => !offer.personal)], more, issue };
  }

  /** 真的列一页。只有明确说打不开才算读不了；断网、限流说明不了，抛出去停下来。 */
  async function canRead(
    accountId: string,
    remoteId: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    try {
      await sessions.documents(accountId, async (documents) => {
        for await (const _page of eachUntilAborted(documents.list({ remoteId }, signal), signal))
          return;
      });
      return true;
    } catch (error) {
      if (error instanceof ConnectorError && UNREADABLE.has(error.code)) return false;
      throw error;
    }
  }
}
