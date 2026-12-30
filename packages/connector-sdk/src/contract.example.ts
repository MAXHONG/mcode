import type { ConnectorDefinition, ConnectorDocumentItem } from "./contract.js";

/** 示例：一个只有一篇文档的连接器。真正的程序把它交给 defineConnector。 */
export const exampleConnector: ConnectorDefinition = {
  async signIn(request, prompter) {
    const { token = "" } = await prompter.form({
      title: { "zh-CN": "登录", "en-US": "Sign in" },
      description: { "zh-CN": "填写访问令牌。", "en-US": "Enter the access token." },
      fields: [
        {
          key: "token",
          title: { "zh-CN": "访问令牌", "en-US": "Access token" },
          secret: true,
          required: true,
        },
      ],
    });
    return {
      identity: { key: null, name: null, organization: null },
      grants: request.grants.map((id) => ({ id, state: "granted" })),
      secrets: { token },
      note: null,
    };
  },
  open: () => ({
    documents: {
      listSources: async () => ({ items: [source], nextCursor: null }),
      resolveLink: async () => source,
      async *list() {
        yield [handbook];
      },
      verify: async (documents) =>
        documents.map(({ remoteId }) => ({ remoteId, state: "present" as const })),
      open: async (_document, { knownVersion }) => {
        const facts = { version: handbook.version, modifiedAt: handbook.modifiedAt };
        return knownVersion === handbook.version
          ? { ...facts, kind: "not-modified" }
          : {
              ...facts,
              kind: "text",
              format: "markdown",
              text: "# 报销制度\n\n每月 25 日前提交。",
            };
      },
    },
  }),
};

const source = {
  remoteId: "handbook",
  kind: "library" as const,
  name: "员工手册",
  url: null,
  detail: null,
};

const handbook: ConnectorDocumentItem = {
  remoteId: "expenses",
  remoteType: "page",
  title: "报销制度",
  url: null,
  format: "markdown",
  version: "3",
  modifiedAt: Date.UTC(2026, 10, 2),
  path: "",
};
