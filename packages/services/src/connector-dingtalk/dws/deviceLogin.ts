import { stripVTControlCharacters } from "node:util";
import { ConnectorError, type ConnectorText } from "@mcode/shared";
import type { ConnectorPrompter } from "../../connectors/driver.js";
import { optionalText, requireId } from "../shape.js";
import type { DwsClient } from "./client.js";
import { dws } from "./commands.js";
import { classify, parseObject, readReport } from "./report.js";

/** 不管平台给多久，dws 等一个授权码最多 10 分钟。 */
const CODE_LIFETIME_MS = 10 * 60_000;
/** 留出换一次授权码的时间。 */
const LOGIN_TIMEOUT_MS = 2 * CODE_LIFETIME_MS + 60_000;
const LOGIN_HOST = "login.dingtalk.com";

export interface DwsIdentity {
  corpId: string;
  userId: string;
  name: string | null;
  organization: string | null;
}

/**
 * 设备码登录。链接和用户码只出现在 stderr 的中文提示里；用户同意得太晚、换令牌时授权码已经失效的话，
 * dws 会重新申请并再打印一遍，所以每次出现都换掉界面上的二维码。取消就是结束这个进程。
 */
export async function logIn(
  client: DwsClient,
  prompter: Pick<ConnectorPrompter, "scan" | "working">,
  step: { title: ConnectorText; description: ConnectorText },
  signal: AbortSignal,
): Promise<DwsIdentity> {
  let userCode: string | null = null;
  let expiresAt = 0;
  const output = await client.run(dws.logIn(), {
    signal,
    priority: "interactive",
    timeoutMs: LOGIN_TIMEOUT_MS,
    onNotice(raw) {
      const line = stripVTControlCharacters(raw);
      const code = /授权码[:：]\s*(\S+)/u.exec(line)?.[1];
      if (code) userCode = code;
      const seconds = /授权码将在\s*(\d+)\s*秒后过期/u.exec(line)?.[1];
      if (seconds) expiresAt = client.now() + Math.min(Number(seconds) * 1000, CODE_LIFETIME_MS);
      const link = /^\s*(https?:\/\/\S+[?&]user_code=\S+)\s*$/u.exec(line)?.[1];
      if (link) prompter.scan({ ...step, url: officialLink(link), userCode, expiresAt });
      else if (line.includes("使用授权码换取")) prompter.working();
    },
  });
  const body = parseObject(output.stdout);
  if (output.exitCode !== 0 || body?.success !== true) {
    const report = readReport(output, body);
    const failure = output.timedOut
      ? new ConnectorError("login-expired")
      : (loginFailure(report.message) ?? classify(report, client.now()));
    client.logger.warn("dingtalk-cli-login-ended", {
      exit: output.exitCode ?? -1,
      code: failure.code,
      detail: failure.detail ?? "",
    });
    throw failure.code === "platform-failed" ? new ConnectorError("login-failed") : failure;
  }
  return {
    corpId: requireId(body, "corp_id"),
    userId: requireId(body, "user_id"),
    name: optionalText(body, "user_name"),
    organization: optionalText(body, "corp_name"),
  };
}

function officialLink(link: string): string {
  const url = URL.canParse(link) ? new URL(link) : null;
  if (url?.protocol !== "https:" || url.hostname !== LOGIN_HOST || url.username || url.password)
    throw new ConnectorError("platform-changed");
  return url.href;
}

/**
 * 登录失败只给文字，没有错误码。管理员没放行分四种，界面要据此写出不同的转发文案：
 * org-switch 总开关没开；channel 没有放行“其他渠道”；user 本人不在允许的名单里；other 其他企业安全限制。
 */
function loginFailure(message: string): ConnectorError | null {
  const blocked = (detail: string) => new ConnectorError("blocked-by-admin", { detail });
  if (message.includes("拒绝了授权")) return new ConnectorError("login-denied");
  if (/授权码已过期|授权超时|等待授权超时/u.test(message))
    return new ConnectorError("login-expired");
  if (/暂无\s*CLI\s*数据访问权限/u.test(message)) return blocked("org-switch");
  if (/渠道管控|当前渠道/u.test(message)) return blocked("channel");
  if (/尚未开启\s*CLI\s*数据访问权限/u.test(message)) return blocked("user");
  if (message.includes("未通过企业安全认证")) return blocked("other");
  return null;
}
