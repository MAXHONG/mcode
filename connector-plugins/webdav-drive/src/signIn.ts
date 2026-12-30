import {
  type ConnectorContext,
  ConnectorError,
  type ConnectorPrompter,
  type ConnectorSecrets,
  type ConnectorSignInRequest,
  type ConnectorSignInResult,
  type ConnectorText,
  RedirectRefused,
} from "@mcode-dev/connector-sdk";
import { NO_PASSWORD_SIGN_IN, type WebDavAccount, WebDavClient } from "./client.js";
import { ROOT } from "./remotePath.js";
import { isPlainHttp, likelyAddresses, parseServerAddress } from "./serverAddress.js";
import { FIELDS, FORM_HELP, FORM_TITLE, PLAIN_HTTP, PROBLEMS, signInAgain } from "./texts.js";

const MAX_ATTEMPTS = 10;

/** 问地址、用户名和应用密码，当场试一次。填错时说明哪里不对，请用户再填。 */
export async function signIn(
  request: ConnectorSignInRequest,
  prompter: ConnectorPrompter,
  context: ConnectorContext,
): Promise<ConnectorSignInResult> {
  const known = readAccount(request.current);
  let problem: ConnectorText | undefined;
  const accepted = new Set<string>();
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const typed = await askAccount(prompter, known, problem);
    const server = parseServerAddress(typed.server);
    if (!server) {
      problem = PROBLEMS.badAddress();
      continue;
    }
    // 先问再连：试一次就已经把密码发出去了。
    if (isPlainHttp(server) && !accepted.has(server)) {
      const { host } = new URL(server);
      const { title, description, action } = PLAIN_HTTP;
      await prompter.confirm({ title, description: description(host), action });
      accepted.add(server);
    }
    await prompter.working();
    const outcome = await tryAddresses(context, { ...typed, server }, known !== null);
    if (typeof outcome === "string") return toResult(request.grants, { ...typed, server: outcome });
    problem = outcome;
  }
  throw new ConnectorError("login-failed");
}

async function askAccount(
  prompter: ConnectorPrompter,
  known: WebDavAccount | null,
  problem: ConnectorText | undefined,
): Promise<WebDavAccount> {
  const { server, username, password } = FIELDS;
  if (known) {
    // 换服务器或换用户要另外连接，不能盖掉原来的账号。
    const answer = await prompter.form({
      title: FORM_TITLE,
      description: signInAgain(new URL(known.server).host, known.username),
      problem,
      fields: [password],
    });
    return { ...known, password: answer.password ?? "" };
  }
  const answer = await prompter.form({
    title: FORM_TITLE,
    description: FORM_HELP,
    problem,
    fields: [server, username, password],
  });
  return {
    server: answer.server ?? "",
    username: answer.username ?? "",
    password: answer.password ?? "",
  };
}

/** 返回能用的地址，或者给用户看的原因。 */
async function tryAddresses(
  context: ConnectorContext,
  account: WebDavAccount,
  exact: boolean,
): Promise<string | ConnectorText> {
  const addresses = exact ? [account.server] : likelyAddresses(account.server, account.username);
  let first: ConnectorText | null = null;
  for (const server of addresses) {
    const client = new WebDavClient(context, { ...account, server });
    try {
      if ((await client.stat(ROOT, context.signal)).folder) return server;
      first ??= PROBLEMS.notWebDav(new URL(server).host);
    } catch (error) {
      if (!(error instanceof ConnectorError) || context.signal.aborted) throw error;
      const { text, final } = explain(error, new URL(server).host);
      if (final) return text;
      first ??= text;
    }
  }
  return first ?? PROBLEMS.notWebDav(new URL(account.server).host);
}

/** final：换别的路径再试也一样。 */
function explain(error: ConnectorError, host: string): { text: ConnectorText; final: boolean } {
  switch (error.code) {
    case "signed-out":
      return {
        text:
          error.detail === NO_PASSWORD_SIGN_IN
            ? PROBLEMS.otherSignIn(host)
            : PROBLEMS.wrongPassword(host),
        final: true,
      };
    case "offline":
      return { text: networkProblem(error, host), final: true };
    case "rate-limited":
      throw error;
    case "platform-failed":
      if (!(error.cause instanceof RedirectRefused))
        return { text: PROBLEMS.serverError(host), final: false };
      // 首页跳到登录页很常见，还要接着试真正的 WebDAV 路径。
      return error.cause.target
        ? { text: PROBLEMS.redirected(withoutQuery(error.cause.target)), final: false }
        : { text: PROBLEMS.notWebDav(host), final: false };
    default:
      return { text: PROBLEMS.notWebDav(host), final: false };
  }
}

function withoutQuery(url: URL): string {
  return `${url.origin}${url.pathname}`;
}

function networkProblem({ cause }: ConnectorError, host: string): ConnectorText {
  // fetch 把真正的原因放在里面一层。
  const inner = cause instanceof Error ? (cause.cause ?? cause) : null;
  const code = inner instanceof Error && "code" in inner ? String(inner.code) : "";
  // 内网的 NAS 常常只有 http，用户又没有写 http://。
  if (code === "ERR_SSL_WRONG_VERSION_NUMBER") return PROBLEMS.notHttps(host);
  return /CERT|SELF_SIGNED|UNABLE_TO_|SSL|TLS/u.test(code)
    ? PROBLEMS.badCertificate(host)
    : PROBLEMS.unreachable(host);
}

function toResult(grants: readonly string[], account: WebDavAccount): ConnectorSignInResult {
  const { server, username, password } = account;
  const { host } = new URL(server);
  return {
    identity: { key: `${server}\n${username}`, name: username, organization: host },
    grants: grants.map((id) => ({ id, state: "granted" })),
    secrets: { server, username, password },
    note: null,
  };
}

/** 保存的凭证也要核对：可能是别的版本写的。 */
export function readAccount(secrets: ConnectorSecrets | null): WebDavAccount | null {
  const { server, username, password } = secrets ?? {};
  if (typeof server !== "string" || parseServerAddress(server) !== server) return null;
  if (typeof username !== "string" || typeof password !== "string") return null;
  return { server, username, password };
}
