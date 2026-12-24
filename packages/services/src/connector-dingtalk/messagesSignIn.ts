import { ConnectorError, type ConnectorText } from "@mcode/shared";
import type {
  ConnectorContext,
  ConnectorIdentity,
  ConnectorPrompter,
} from "../connectors/driver.js";
import type { DingtalkDriverOptions } from "./contract.js";
import type { MessagesEntry } from "./credentials.js";
import { DwsClient } from "./dws/client.js";
import { dws } from "./dws/commands.js";
import { logIn } from "./dws/deviceLogin.js";
import { DWS_VERSION } from "./dws/release.js";
import { DwsFailure } from "./dws/report.js";
import { findOwnOpenId } from "./dws/self.js";

const DOWNLOAD_STEP: Record<"title" | "description" | "action", ConnectorText> = {
  title: { "zh-CN": "下载钉钉官方工具", "en-US": "Download DingTalk's official tool" },
  description: {
    "zh-CN":
      "收发消息要用钉钉官方的命令行工具。Mcode 会从 npm 官方源下载（约 20 MB），核对校验值之后放在这台电脑的 Mcode 数据目录里，不会安装到系统中。以后更新 Mcode 时，如果需要新版本会自动下载。",
    "en-US":
      "Messages go through DingTalk's official command-line tool. Mcode downloads it from the official npm registry (about 20 MB), checks it against a known checksum and keeps it in the Mcode data folder on this computer. Nothing is installed system-wide. If a later Mcode update needs a newer version, it is downloaded automatically.",
  },
  action: { "zh-CN": "下载并继续", "en-US": "Download and continue" },
};

const SCAN_STEP: Record<"title" | "description", ConnectorText> = {
  title: { "zh-CN": "登录钉钉消息", "en-US": "Sign in for messages" },
  description: {
    "zh-CN":
      "在钉钉官方页面登录，或用手机钉钉扫码，选择组织（也连接了文档时，选同一个）。页面上的授权码要和下面的确认码一样，再点同意。公司有自己的登录页时，点“扫码登录”，在二维码下面往下翻，点“企业账号”，再填组织代码。提示没有权限时，要请公司管理员先放行。",
    "en-US":
      "Sign in on DingTalk's official page or scan with your phone. Choose your organization (same as for documents), check that the code matches the one below, and approve. For a company sign-in page, choose “扫码登录” (scan), then “企业账号” (enterprise account) further down. No permission? Ask your administrator.",
  },
};

const LOGOUT_TIMEOUT_MS = 5_000;

export interface MessagesSignInResult {
  identity: ConnectorIdentity;
  entry: MessagesEntry;
}

/**
 * 收发消息的登录：需要时下载官方工具，再扫码。凭证由工具自己存在 context.directory 里。
 * expected 是读文档的登录对应的 corpId:userId，知道时两边必须是同一个人。
 * 没成功就删掉目录：留着会在登录完成后换掉账号原来的目录。
 */
export async function signInToMessages(
  options: DingtalkDriverOptions,
  prompter: ConnectorPrompter,
  context: ConnectorContext,
  expected: string | null,
): Promise<MessagesSignInResult> {
  const { signal } = context;
  const client = new DwsClient(context, options);
  let signedIn = false;
  try {
    if (!(await client.installed())) {
      await prompter.confirm(DOWNLOAD_STEP);
      prompter.working();
      await client.executable();
    }
    await confirmRunnable(client, signal);
    const person = await logIn(client, prompter, SCAN_STEP, signal);
    signedIn = true;
    prompter.working();
    const profile = `${person.corpId}:${person.userId}`;
    if (expected !== null && expected !== profile) throw new ConnectorError("account-mismatch");
    const own = new DwsClient(context, options, profile);
    await confirmAccess(own, signal);
    const openId = await findOwnOpenId(own, person.userId, context.now(), {
      signal,
      priority: "interactive",
    }).catch(() => null);
    signal.throwIfAborted();
    return {
      identity: { key: profile, name: person.name, organization: person.organization },
      entry: { profile, userId: person.userId, openId, signedInAt: context.now() },
    };
  } catch (error) {
    if (signedIn) await client.finish(dws.logOut(), LOGOUT_TIMEOUT_MS);
    await client.home.discard().catch(() => undefined);
    throw error;
  }
}

/** 数据目录不允许执行程序、被杀毒软件拦下时，在扫码之前就告诉用户。 */
async function confirmRunnable(client: DwsClient, signal: AbortSignal): Promise<void> {
  const output = await client.run(dws.version(), { signal, priority: "interactive" });
  if (output.exitCode !== 0 || !output.stdout.includes(`v${DWS_VERSION}`))
    throw new ConnectorError("tool-unavailable");
}

/** 真的读一次：有的限制登录时不说，调用时才拒绝。断网、限流和平台故障不说明授权有问题。 */
async function confirmAccess(client: DwsClient, signal: AbortSignal): Promise<void> {
  try {
    await client.read(dws.probe(), { signal, priority: "interactive" });
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof ConnectorError)) throw error;
    const kind = error instanceof DwsFailure ? error.kind : null;
    if (kind === "unauthorized") throw new ConnectorError("login-failed");
    if (kind !== "transient" && kind !== "throttled" && error.code !== "platform-failed")
      throw error;
    client.logger.warn("dingtalk-sign-in-unconfirmed", { code: error.code });
  }
}
