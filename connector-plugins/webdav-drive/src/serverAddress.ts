/** 用户填的地址 → 以“/”结尾的完整地址；看不懂、或者地址里夹着用户名密码时返回 null。 */
export function parseServerAddress(input: string): string | null {
  const text = input.trim();
  const full = /^[a-z][a-z0-9+.-]*:\/\//iu.test(text) ? text : `https://${text}`;
  if (!URL.canParse(full)) return null;
  const url = new URL(full);
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (!url.hostname || url.username || url.password) return null;
  const path = url.pathname.replace(/\/{2,}/gu, "/");
  return `${url.origin}${path.endsWith("/") ? path : `${path}/`}`;
}

export function isPlainHttp(server: string): boolean {
  return server.startsWith("http:");
}

/**
 * 用户填的地址不能直接用时，再试这几个常见的位置：很多人只填网站首页。都在同一个源里，
 * 密码不会发到别处。
 */
export function likelyAddresses(server: string, username: string): string[] {
  const user = encodeURIComponent(username);
  if (server.endsWith("/remote.php/dav/")) return [`${server}files/${user}/`, server];
  const guesses = [server, `${server}remote.php/dav/files/${user}/`, `${server}remote.php/webdav/`];
  if (new URL(server).pathname === "/") guesses.push(`${server}dav/`, `${server}webdav/`);
  return guesses;
}
