// macOS 和 Windows 默认不区分文件名大小写：InboxPage.tsx 和 inboxPage.ts 在 Linux 上是两个模块，
// 在那两个系统上会被解析成同一个，构建直接失败（v4.6.0 只发出了 Linux 安装包）。
import { execFileSync } from "node:child_process";
import { posix } from "node:path";

const files = execFileSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  },
).split("\0");

const spellings = new Map();
function record(name) {
  const key = name.toLowerCase();
  if (!spellings.has(key)) spellings.set(key, new Set());
  spellings.get(key).add(name);
}

for (const file of new Set(files.filter(Boolean))) {
  // 同名不同扩展名的源码也算：import 时不看扩展名。
  record(file.replace(/(\.d)?\.[cm]?[jt]sx?$/, ""));
  for (let dir = posix.dirname(file); dir !== "."; dir = posix.dirname(dir)) record(`${dir}/`);
}

const clashes = [...spellings.values()].filter((names) => names.size > 1);
for (const names of clashes) {
  console.error(`只有大小写不同，在 macOS 和 Windows 上会冲突：${[...names].sort().join("、")}`);
}
if (clashes.length > 0) process.exit(1);
console.log(`文件名大小写检查通过（${files.length - 1} 个文件）。`);
