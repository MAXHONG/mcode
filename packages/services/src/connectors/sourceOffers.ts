import { type ConnectorSourceCandidate, plainLabel } from "@mcode/shared";
import type { RemoteScope } from "#src/library/remote.js";
import type { ConnectorSourceOffer } from "./driver.js";
import { isWebUrl } from "./inputSchemas.js";

const MAX_NAME_CHARS = 200;
const MAX_DETAIL_CHARS = 500;

/**
 * 驱动给的来源换成给界面、给资料库用的：平台来的名字和网址先清理，再标出已经在同步的。scopes 是资料库里
 * 全部的来源，自动选来源和用户自己选都按同一个标准认“已经加过”。
 */
export function toCandidate(
  { personal, suggested: _suggested, ...offer }: ConnectorSourceOffer,
  scopes: readonly RemoteScope[],
  account: { connector: string; accountId: string },
): ConnectorSourceCandidate {
  const syncing = scopes.filter(
    (scope) => scope.connector === account.connector && scope.remoteId === offer.remoteId,
  );
  const own = syncing.find((scope) => scope.accountId === account.accountId);
  const other = personal
    ? undefined
    : syncing.find((scope) => scope.accountId !== account.accountId);
  return {
    ...offer,
    name: plainLabel(offer.name, MAX_NAME_CHARS),
    detail: offer.detail && plainLabel(offer.detail, MAX_DETAIL_CHARS),
    url: offer.url && isWebUrl(offer.url) ? offer.url : null,
    added: own !== undefined,
    ...(own ? { sourceId: own.id } : {}),
    addedByAccountId: other?.accountId ?? null,
  };
}
