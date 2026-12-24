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
import { DWS_VERSION, toolMegabytes } from "./dws/release.js";
import { DwsFailure } from "./dws/report.js";
import { findOwnOpenId } from "./dws/self.js";

const CHECKING: ConnectorText = {
  "zh-CN": "正在核对下载的文件",
  "en-US": "Checking the downloaded file",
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
 * expected 是读文档的登录对应的 corpId:userId，知道时两边必须是同一个人；position 是这次登录的第几项。
 * 没成功就删掉目录：留着会在登录完成后换掉账号原来的目录。
 */
export async function signInToMessages(
  options: DingtalkDriverOptions,
  prompter: ConnectorPrompter,
  context: ConnectorContext,
  { expected, position }: { expected: string | null; position: number },
): Promise<MessagesSignInResult> {
  const { signal } = context;
  const client = new DwsClient(context, options);
  let signedIn = false;
  try {
    if (!(await client.installed())) await client.executable(showDownload(prompter));
    await confirmRunnable(client, signal);
    const person = await logIn(client, prompter, scanStep(position), signal);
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

/** 要下载什么、多大、从哪里来，用户点开始之前已经在说明里看过，这里只报进度。 */
function showDownload(prompter: ConnectorPrompter): (ratio: number) => void {
  const size = toolMegabytes();
  const downloading: ConnectorText = {
    "zh-CN": `正在下载钉钉官方工具${size ? `（约 ${size} MB）` : ""}`,
    "en-US": `Downloading DingTalk's official tool${size ? ` (about ${size} MB)` : ""}`,
  };
  let shown = 0;
  prompter.working({ text: downloading, ratio: 0 });
  return (ratio) => {
    if (ratio >= 1) prompter.working({ text: CHECKING, ratio: null });
    else if (ratio - shown >= 0.05) {
      shown = ratio;
      prompter.working({ text: downloading, ratio });
    }
  };
}

function scanStep(position: number): typeof SCAN_STEP {
  if (position === 1) return SCAN_STEP;
  const { title, description } = SCAN_STEP;
  return {
    title: {
      "zh-CN": `第 ${position} 项，共 ${position} 项：${title["zh-CN"]}`,
      "en-US": `Step ${position} of ${position}: ${title["en-US"]}`,
    },
    description,
  };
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
