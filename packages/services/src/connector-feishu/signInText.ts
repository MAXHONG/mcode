import type { ConnectorText } from "@mcode/shared";
import { originsOf } from "./endpoints.js";
import type { AppCredentials } from "./credentials.js";
import type { GrantId } from "./scopes.js";

/** 登录时每一步写给用户看的话。 */
export interface StepText {
  title: ConnectorText;
  description: ConnectorText;
}

const PURPOSES: Record<GrantId, ConnectorText> = {
  documents: { "zh-CN": "读取文档", "en-US": "reading documents" },
  edit: { "zh-CN": "修改文档", "en-US": "editing documents" },
  comments: { "zh-CN": "查看和回复评论", "en-US": "reading and replying to comments" },
  messages: { "zh-CN": "读取消息", "en-US": "reading messages" },
  send: { "zh-CN": "以你的名义发消息", "en-US": "sending messages as you" },
};

export function createAppStep(grants: readonly GrantId[]): StepText {
  const purpose = purposeOf(grants);
  return {
    title: { "zh-CN": "第 1 步：创建你的飞书应用", "en-US": "Step 1: Create your Feishu app" },
    description: {
      "zh-CN": `在飞书官方页面登录，或用手机飞书扫码，确认创建。这个应用只属于你，用来${purpose["zh-CN"]}。`,
      "en-US": `Sign in on Feishu's official page, or scan with Feishu or Lark on your phone, and confirm. The app belongs only to you and is used for ${purpose["en-US"]}.`,
    },
  };
}

export function extendAppStep(grants: readonly GrantId[]): StepText {
  const purpose = purposeOf(grants);
  return {
    title: {
      "zh-CN": "第 1 步：给你的飞书应用增加权限",
      "en-US": "Step 1: Add permissions to your Feishu app",
    },
    description: {
      "zh-CN": `在飞书官方页面登录，或用手机飞书扫码，确认增加的权限。还是原来那个只属于你的应用，这次增加的权限用来${purpose["zh-CN"]}。`,
      "en-US": `Sign in on Feishu's official page, or scan with Feishu or Lark on your phone, and confirm the added permissions. It is the same app that belongs only to you; the added permissions are used for ${purpose["en-US"]}.`,
    },
  };
}

/** second 表示前面已经同意过一次。 */
export function authorizeStep(grants: readonly GrantId[], second: boolean): StepText {
  const purpose = purposeOf(grants);
  return {
    title: {
      "zh-CN": `${second ? "第 2 步：" : ""}授权${purpose["zh-CN"]}`,
      "en-US": `${second ? "Step 2: " : ""}Allow ${purpose["en-US"]}`,
    },
    description: {
      "zh-CN": "在飞书官方页面同意列出的权限，也可以用手机飞书扫码。去掉勾选的部分会用不了。",
      "en-US":
        "Approve the listed permissions on Feishu's official page, or scan with Feishu or Lark on your phone. Anything you uncheck will not work.",
    },
  };
}

function purposeOf(grants: readonly GrantId[]): ConnectorText {
  const list = (locale: "zh-CN" | "en-US") =>
    new Intl.ListFormat(locale).format(grants.map((id) => PURPOSES[id][locale]));
  return { "zh-CN": list("zh-CN"), "en-US": list("en-US") };
}

export function noRefreshNote({ id, brand }: AppCredentials): string {
  const { open } = originsOf(brand, {});
  const url = `${open}/app/${id}/safe`;
  return brand === "lark"
    ? `This authorization cannot be renewed automatically and expires in about 2 hours. Open ${url}, turn on refreshing user_access_token, then sign in again.`
    : `这次授权不能自动续期，大约 2 小时后要重新登录。请打开 ${url}，开启“刷新 user_access_token”，再重新登录一次。`;
}
