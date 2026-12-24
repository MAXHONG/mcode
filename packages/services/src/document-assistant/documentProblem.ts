import type { ConnectorIssueCode } from "@mcode/shared";

const GONE = "找不到，可能已经删除";

const PROBLEMS: Partial<Record<ConnectorIssueCode, string>> = {
  "document-restricted": "所有者禁止复制或下载，所以不读，也不改。不要教用户别的办法",
  "document-forbidden": "用户的账号没有权限看，可以在网页上申请",
  "document-unsupported":
    "接口读不了这一类文档。用户可以在网页上下载，再放进资料库，点“这次也参考它”来问",
  "link-unsupported": "不是文档的网址，或者平台认不出来",
  "document-too-large": "太大，平台不让用接口读",
};

/** 一篇文档读不了时，照实告诉模型是哪一种。 */
export const documentProblem = (code: ConnectorIssueCode): string => PROBLEMS[code] ?? GONE;
