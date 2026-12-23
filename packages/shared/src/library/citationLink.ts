const CITATION_PREFIX = "#mcode-library/";

export interface LibraryCitationTarget {
  turnId: string;
  index: number;
}

/**
 * 出处链接只用 ASCII 的站内锚点：自定义协议会被 Markdown 消毒步骤去掉，
 * 未编码的中文会被标成 blocked。
 */
export function formatLibraryCitationHref(target: LibraryCitationTarget): string {
  return `${CITATION_PREFIX}${encodeURIComponent(target.turnId)}/${target.index}`;
}

export function parseLibraryCitationHref(
  href: string | null | undefined,
): LibraryCitationTarget | null {
  if (!href?.startsWith(CITATION_PREFIX)) return null;
  const match = /^([^/]+)\/(\d{1,4})$/u.exec(href.slice(CITATION_PREFIX.length));
  if (!match) return null;
  try {
    return { turnId: decodeURIComponent(match[1]!), index: Number(match[2]) };
  } catch {
    return null;
  }
}
