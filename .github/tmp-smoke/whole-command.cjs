// 对比升级前后的 cross-spawn：把整条命令写进 command 时的表现。
const { mkdtempSync, writeFileSync, mkdirSync } = require("node:fs");
const { join } = require("node:path");
const { tmpdir } = require("node:os");
const root = mkdtempSync(join(tmpdir(), "whole-"));
const spaced = join(root, "with space");
mkdirSync(spaced);
for (const dir of [root, spaced]) {
  writeFileSync(join(dir, "probe.cmd"), "@echo off\r\necho probe[%*]\r\n");
}
const PATH = `${root};${process.env.PATH ?? process.env.Path}`;
const env = { ...process.env };
for (const key of Object.keys(env)) if (key.toUpperCase() === "PATH") delete env[key];
env.PATH = PATH;
const cases = [
  ["probe --stdio x", []], ["probe", ["--stdio", "x"]], ["npx --version", []], ["npx", ["--version"]], ["node --version", []],
  ["npx -y cowsay@1.6.0 hi", []], [`${join(root, "probe")} --stdio`, []], [join(spaced, "probe"), ["a b"]], [`"${join(spaced, "probe.cmd")}"`, ["a b"]], ["probe.cmd --stdio", []],
];
for (const [command, args] of cases) {
  for (const name of ["old", "new"]) {
    const spawn = require(join(process.env.CS_ROOT, "node_modules", name));
    const r = spawn.sync(command, args, { env, encoding: "utf8", windowsHide: true });
    console.log(`CMP\t${name}\t${JSON.stringify(command.replaceAll(root, "<root>"))} ${JSON.stringify(args)}\t退出 ${r.status}\t${JSON.stringify((r.stdout ?? "").trim().slice(0, 120))}\t${JSON.stringify((r.error?.message ?? r.stderr ?? "").trim().slice(0, 200))}`);
  }
}
