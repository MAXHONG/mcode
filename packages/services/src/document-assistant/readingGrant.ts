import { type AssistantCoverage, ConnectorError } from "@mcode/shared";
import type { EditingAccount, EditingAccountRef } from "#src/connectors/editing.js";
import type { OpenDocument } from "./documentBook.js";
import type { DocumentRow } from "./documentStore.js";
import { readJson } from "./jsonColumns.js";
import type { CardBody } from "./planStore.js";

/** 这一篇要的那一项还没有授权。哪一类文档要哪一项，读的时候才知道；别的几篇可能照常能读。 */
export class ReadingGrantNeeded extends ConnectorError {
  constructor(
    readonly document: OpenDocument,
    readonly grant: string,
  ) {
    super("permission-missing", { detail: grant });
  }
}

/** 请用户补哪一项就能读。飞书的 detail 可能是平台的权限名，请用户授权也补不上，不算。 */
export function grantToAsk(
  accounts: readonly EditingAccount[],
  account: EditingAccountRef,
  error: unknown,
): string | null {
  if (!(error instanceof ConnectorError) || error.code !== "permission-missing") return null;
  const reading = findAccount(accounts, account)?.reading ?? [];
  return reading.find(({ id }) => id === error.detail)?.id ?? null;
}

export function isGrantHeld(
  accounts: readonly EditingAccount[],
  row: Pick<DocumentRow, "connector" | "account_id">,
  grant: string,
): boolean {
  const found = accounts.find(
    ({ connector, accountId }) => connector === row.connector && accountId === row.account_id,
  );
  return found?.reading.some(({ id, state }) => id === grant && state === "granted") ?? false;
}

/** 出计划时因为没有授权没读成，现在也还没有授权的一篇。 */
export function isUngranted(accounts: readonly EditingAccount[], row: DocumentRow): boolean {
  const grant = readJson<AssistantCoverage | null>(row.reading, null)?.grant;
  return grant !== undefined && !isGrantHeld(accounts, row, grant);
}

export function findAccount(
  accounts: readonly EditingAccount[],
  { connector, accountId }: EditingAccountRef,
): EditingAccount | undefined {
  return accounts.find(
    (account) => account.connector === connector && account.accountId === accountId,
  );
}

/** 等用户授权才读得了的几篇，和要补的几项，都是同一个账号的。 */
export interface ReadingWait {
  documents: number[];
  grants: string[];
}

/** 请用户授权的卡片：读正文，或没有 reading 时读评论。 */
export function grantBody(
  { document, reading }: { document: OpenDocument; reading: ReadingWait | null },
  accounts: readonly EditingAccount[],
): CardBody {
  const { account } = document.online!;
  const found = findAccount(accounts, account);
  if (!found) throw new ConnectorError("not-found");
  const { connector, accountId } = account;
  if (!reading)
    return {
      kind: "grant",
      connector,
      accountId,
      grants: found.comments.grants,
      reviewing: found.comments.state === "pending-review",
    };
  const { documents, grants } = reading;
  const states = found.reading.filter(({ id }) => grants.includes(id));
  const reviewing = states.every(({ state }) => state === "pending-review");
  return { kind: "grant", connector, accountId, grants, reviewing, documents };
}
