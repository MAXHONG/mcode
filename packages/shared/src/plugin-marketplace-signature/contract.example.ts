import {
  checkPluginMarketplaceSignature,
  findPluginRevocation,
  readPluginMarketplaceRevision,
  readPluginRevocations,
} from "./contract.js";

const trustedKeys = ["MCowBQYDK2VwAyEAZOeqaUxm+oFlZ5mfgQFNY6s9ZRhqpefSLowJdmNBS0w="];

const document = {
  name: "mcode-plugins",
  revision: 3,
  plugins: [],
  revoked: [
    {
      name: "xinghe-oa",
      versions: ["0.1.0"],
      reason: { "zh-CN": "会漏掉部分文档", "en-US": "It can miss documents" },
    },
  ],
};

// 缺少签名时拒绝；签名对了才看版次和停用名单。
export const unsigned = checkPluginMarketplaceSignature(document, trustedKeys);
export const revision = readPluginMarketplaceRevision(document);
export const revoked = findPluginRevocation(readPluginRevocations(document), "xinghe-oa", "0.1.0");
