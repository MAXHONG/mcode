import type { ConnectorText } from "@mcode/shared";

/** 写给用户的说明。path 和 detail 是给连接器作者看的位置和原因，不翻译。 */
export const reasons = {
  needsNewerMcode: (range: string): ConnectorText => ({
    "zh-CN": `它需要更新版本的 Mcode（连接器版本 ${range}）。更新 Mcode 后再试。`,
    "en-US": `It needs a newer version of Mcode (connector version ${range}). Update Mcode and try again.`,
  }),
  madeForOlderMcode: (range: string): ConnectorText => ({
    "zh-CN": `它是给更早版本的 Mcode 做的（连接器版本 ${range}），要等作者更新。`,
    "en-US": `It was made for an earlier version of Mcode (connector version ${range}). Wait for its author to update it.`,
  }),
  badDeclaration: (path: string, detail: string): ConnectorText => ({
    "zh-CN": `插件里的说明写得不对，请联系作者。位置：${path}（${detail}）`,
    "en-US": `The plugin's description is not valid. Contact its author. Location: ${path} (${detail})`,
  }),
  packageUnreadable: (): ConnectorText => ({
    "zh-CN": "插件的文件读不出来，请重新安装。",
    "en-US": "The plugin's files cannot be read. Install it again.",
  }),
  packageTooLarge: (maxFiles: number, maxMegabytes: number): ConnectorText => ({
    "zh-CN": `插件太大，没有办法检查。最多 ${maxFiles} 个文件、共 ${maxMegabytes} MB。`,
    "en-US": `The plugin is too large to check. The limit is ${maxFiles} files and ${maxMegabytes} MB in total.`,
  }),
  packageEscapes: (path: string): ConnectorText => ({
    "zh-CN": `插件里有指向其他位置的链接，不能运行：${path}`,
    "en-US": `The plugin contains a link to a location outside its own folder, so it cannot run: ${path}`,
  }),
  specialFile: (path: string): ConnectorText => ({
    "zh-CN": `插件里有不是普通文件的内容，不能运行：${path}`,
    "en-US": `The plugin contains something that is not a regular file, so it cannot run: ${path}`,
  }),
  programMissing: (path: string): ConnectorText => ({
    "zh-CN": `找不到插件里的程序文件：${path}`,
    "en-US": `The plugin's program file cannot be found: ${path}`,
  }),
  programTooLarge: (path: string, maxMegabytes: number): ConnectorText => ({
    "zh-CN": `插件里的程序文件超过 ${maxMegabytes} MB：${path}`,
    "en-US": `The plugin's program file is larger than ${maxMegabytes} MB: ${path}`,
  }),
  revoked: (): ConnectorText => ({
    "zh-CN": "插件市场要求停用这个版本。",
    "en-US": "The plugin marketplace has asked to stop this version.",
  }),
  differentSource: (): ConnectorText => ({
    "zh-CN": "插件市场的地址和上次允许时不一样了。",
    "en-US": "The plugin marketplace's address is different from when you allowed it.",
  }),
  olderVersion: (version: string): ConnectorText => ({
    "zh-CN": `换成了比上次允许时（${version}）更早的版本。`,
    "en-US": `It was replaced with a version earlier than the one you allowed (${version}).`,
  }),
  sameVersion: (): ConnectorText => ({
    "zh-CN": "版本号没有变，内容却和上次允许时不一样了。",
    "en-US": "Its contents are different from what you allowed, but its version is the same.",
  }),
  unknownVersion: (version: string): ConnectorText => ({
    "zh-CN": `内容和上次允许时不一样了，也看不出现在的版本（${version}）是新是旧。`,
    "en-US": `Its contents are different from what you allowed, and it is not clear whether this version (${version}) is newer or older.`,
  }),
};
