import type { ConnectorIssueCode } from "@mcode/shared";

const GONE = "找不到，可能已经删除";

const PROBLEMS: Partial<Record<ConnectorIssueCode, string>> = {
  "document-restricted": "所有者禁止复制或下载，所以不读，也不改。不要教用户别的办法",
  "document-forbidden":
    "用户的账号没有权限看，可以在网页上申请。用户有几个组织的，也可能是授权时选了另一个，要在 Mcode 的“设置 › 连接”里退出登录，再重新连接",
  "document-unsupported":
    "接口读不了这一类文档。用户可以在网页上下载，再放进资料库，点“这次也参考它”来问",
  "link-unsupported": "不是文档的网址，或者平台认不出来",
  "document-too-large": "太大，平台不让用接口读",
};

/** 一篇文档读不了时，照实告诉模型是哪一种。 */
export const documentProblem = (code: ConnectorIssueCode): string => PROBLEMS[code] ?? GONE;

/** 还没有授权读的一篇。what 写是哪一篇，how 写用户怎么授权。说成“没有权限”，用户会去找文档的主人要。 */
export const ungrantedText = (what: string, how: string): string =>
  `${what}没有读：用户还没有授权 Mcode 读这一类文档，和他自己能不能看无关。不要再试，也不要说成没有权限。照实告诉用户这一篇还没有读，要先授权。${how}`;
/** 正在按计划写内容：模型写的字会进文档，不能让它把“没有读”写进去。 */
export const ungrantedSource = (what: string): string =>
  `${what}没有读：用户还没有授权，这次用不上。不要再试，也不要在内容里提到它。照计划里的写法接着写；缺了它就写不出的，不写那一处。`;
export const GRANT_BUTTON = "授权的按钮由程序显示在你的话下面。";
