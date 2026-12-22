// 用（打包后的）agent 真实启动本地 MCP 服务，核对服务收到的参数。只依赖 Node 内置模块。
// 用法：node agent-mcp-smoke.mjs <node 或打包后的可执行文件> <mcode.cjs>
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve as toAbsolute } from "node:path";

const [execPath, agentEntry] = process.argv.slice(2).map((path) => toAbsolute(path));
const isWin = process.platform === "win32";
const root = mkdtempSync(join(tmpdir(), "mcode mcp (smoke) "));
const home = join(root, "home");
const workspace = join(root, "work space");
const pkg = join(root, "probe pkg");
for (const dir of [join(home, ".mcode/cli"), workspace, pkg]) mkdirSync(dir, { recursive: true });
writeFileSync(join(home, ".mcode/cli/config.json"), JSON.stringify({ storage: { dir: join(root, "storage") }, plugins: { enabled: false } }));

// 最小 MCP 服务：把收到的参数写进 MCP_PROBE_OUT，再按协议握手。
writeFileSync(
  join(pkg, "server.js"),
  `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync(process.env.MCP_PROBE_OUT, JSON.stringify({ argv: process.argv.slice(2), electron: process.versions.electron ?? null, node: process.version }));
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  for (let i; (i = buffer.indexOf("\\n")) >= 0; ) {
    const line = buffer.slice(0, i).trim();
    buffer = buffer.slice(i + 1);
    if (!line) continue;
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    const reply = (body) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...body }) + "\\n");
    if (method === "initialize") reply({ result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "probe", version: "1.0.0" } } });
    else if (method === "tools/list") reply({ result: { tools: [{ name: "ping", description: "ping", inputSchema: { type: "object" } }] } });
    else if (method === "ping") reply({ result: {} });
    else reply({ error: { code: -32601, message: "Method not found" } });
  }
});
`,
);
writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "mcp-probe", version: "1.0.0", bin: { "mcp-probe": "server.js" } }));
const npm = (args, cwd) => execFileSync("npm", args, { cwd, shell: isWin, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
const tarball = join(pkg, npm(["pack", "--silent"], pkg).split(/\r?\n/).pop());
const installed = join(root, "installed (x86)");
mkdirSync(installed);
writeFileSync(join(installed, "package.json"), "{}");
npm(["install", "--no-audit", "--no-fund", "--silent", `"${tarball}"`.slice(isWin ? 0 : 1, isWin ? undefined : -1)], installed);
const binDir = join(installed, "node_modules/.bin");
const bin = join(binDir, "mcp-probe");

const tricky = [
  "plain", "two words", "", "a&b|c<d>e", "caret^caret", "100%", "%PATH%", "%USERNAME%", "!PATH!", "(paren)", "semi;comma,eq=",
  'say "hi"', '{"a":"b c","n":[1,2]}', "C:\\dir\\", "C:\\Program Files\\x\\", 'end\\"', "中文 参数", "--flag=va lue", "@scope/pkg@1.2.3", "*.ts", "~", "$HOME", "`id`",
];
const bare = isWin ? `${process.env.SystemRoot}\\System32;${process.env.SystemRoot}` : "/usr/bin:/bin";
const all = {
  "node + 含空格的脚本路径": { command: "node", args: [join(pkg, "server.js"), ...tricky], expect: tricky },
  "npm 生成的命令垫片（完整路径）": { command: bin, args: tricky, expect: tricky },
  "npm 生成的命令垫片（从 PATH 查找）": { command: "mcp-probe", args: tricky, expect: tricky, env: { PATH: `${binDir}${isWin ? ";" : ":"}${process.env.PATH ?? process.env.Path}` } },
  "npx 运行本地包": { command: "npx", args: ["-y", "-p", tarball, "mcp-probe", "--stdio", "two words", "@scope/x"], expect: ["--stdio", "two words", "@scope/x"] },
  "npx 运行线上包 server-everything": { command: "npx", args: ["-y", "@modelcontextprotocol/server-everything"], remote: true },
  "本机没有 Node，回退到内置运行环境": { command: "npx", args: ["-y", "-p", tarball, "mcp-probe", "--stdio", "two words"], expect: ["--stdio", "two words"], env: { PATH: bare }, fallback: true },
  "整条命令写在 command 里": { command: "npx -y @modelcontextprotocol/server-everything", args: [], informational: true },
  ...(isWin
    ? {
        "cmd /c npx": { command: "cmd", args: ["/c", "npx", "-y", "-p", tarball, "mcp-probe", "--stdio"], expect: ["--stdio"] },
        "npx.cmd": { command: "npx.cmd", args: ["-y", "-p", tarball, "mcp-probe", "--stdio"], expect: ["--stdio"] },
      }
    : {}),
};
const only = process.env.SMOKE_ONLY;
const cases = Object.entries(all).filter(([name]) => !only || name.includes(only));

const env = { ...process.env, HOME: home, USERPROFILE: home, ELECTRON_RUN_AS_NODE: "1", npm_config_cache: join(root, "npm-cache") };
// 与桌面主进程一致：安装包里的模型配置由主进程用环境变量告诉 agent。
const packagedProviderConfig = join(dirname(agentEntry), "../config/provider/mcode-builtin.json");
if (existsSync(packagedProviderConfig)) env.MCODE_BUILTIN_PROVIDER_CONFIG_FILE = packagedProviderConfig;
const agent = spawn(execPath, [agentEntry, "app-server", "--stdio"], { env, cwd: workspace, stdio: ["pipe", "pipe", "pipe"] });
let stderr = "";
agent.stderr.on("data", (chunk) => (stderr += chunk));
const waiting = new Map();
let out = "";
agent.stdout.setEncoding("utf8").on("data", (chunk) => {
  out += chunk;
  for (let i; (i = out.indexOf("\n")) >= 0; ) {
    const line = out.slice(0, i).trim();
    out = out.slice(i + 1);
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    if (message.id !== undefined && !message.method) waiting.get(message.id)?.(message);
  }
});
let exited;
agent.on("exit", (code, signal) => { exited = `agent exited ${code} ${signal}`; for (const resolve of waiting.values()) resolve({ error: { message: `agent exited ${code} ${signal}` } }); });
let id = 0;
const request = (method, params) =>
  new Promise((resolve) => {
    const requestId = ++id;
    if (exited) return resolve({ error: { message: exited } });
    const timer = setTimeout(() => resolve({ error: { message: "timed out" } }), Number(process.env.SMOKE_TIMEOUT ?? 180_000));
    waiting.set(requestId, (message) => { clearTimeout(timer); resolve(message); });
    agent.stdin.write(`${JSON.stringify({ id: requestId, method, params })}\n`);
  });

let failed = 0;
for (const [name, spec] of cases) {
  const outFile = join(root, `argv-${id}.json`);
  const serverEnv = Object.entries({ MCP_PROBE_OUT: outFile, ...spec.env }).map(([key, value]) => ({ name: key, value }));
  const server = `probe${id}`;
  const response = await request("mcp/list", {
    workspace: { workspacePath: workspace, workspaceKey: workspace },
    mcpServers: [{ name: server, command: spec.command, args: spec.args, env: serverEnv, scope: "user" }],
  });
  const status = response.result?.statuses[server];
  const seen = existsSync(outFile) ? JSON.parse(readFileSync(outFile, "utf8")) : undefined;
  let problem;
  if (status?.status !== "connected") problem = `状态 ${status?.status ?? "无"}：${status?.error ?? response.error?.message ?? ""}`;
  else if (spec.expect && JSON.stringify(seen?.argv) !== JSON.stringify(spec.expect)) {
    const diff = spec.expect.map((want, i) => [want, seen?.argv[i]]).filter(([want, got]) => want !== got);
    problem = `参数不一致：${JSON.stringify(diff)}`;
  } else if (spec.fallback && process.env.EXPECT_ELECTRON && !seen.electron) problem = "没有用到内置运行环境";
  const label = spec.informational ? "INFO" : problem ? "FAIL" : "PASS";
  if (label === "FAIL") failed++;
  console.log(`${label}\t${name}\t工具 ${status?.toolCount ?? "-"}\t${seen ? `node ${seen.node} electron ${seen.electron}` : ""}\t${problem ?? ""}`);
}
agent.stdin.end();
await new Promise((resolve) => { const t = setTimeout(() => { agent.kill(); resolve(); }, 10_000); agent.on("exit", () => { clearTimeout(t); resolve(); }); });
if (failed) console.log(`agent stderr (${basename(dirname(agentEntry))}):\n${stderr.slice(-4000)}`);
try { rmSync(root, { recursive: true, force: true, maxRetries: 5 }); } catch {}
process.exitCode = failed ? 1 : 0;
