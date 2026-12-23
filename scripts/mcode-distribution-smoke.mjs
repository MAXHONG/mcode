// 在仓库外验证发行包，避免开发机 node_modules 掩盖缺失的 TUI/native/worker 依赖。
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";
import { promisify, stripVTControlCharacters } from "node:util";
import { pathToFileURL } from "node:url";
import { checkLibrary } from "./mcode-distribution/library-smoke.mjs";
import {
  checkFormerOwnerAdopted,
  checkWebProjects,
  seedFormerOwnerData,
} from "./mcode-distribution/web-project-smoke.mjs";

const exec = promisify(execFile);
const archive = process.argv[2];
assert.ok(archive, "Usage: node scripts/mcode-distribution-smoke.mjs <archive.tar.gz>");
const directory = await realpath(await mkdtemp(join(tmpdir(), "mcode-release-smoke-")));
const root = join(directory, "mcode");
const runner = join(root, "bin/mcode.mjs");
const workspace = join(directory, "workspace");
const home = join(directory, "data");
const env = {
  ...process.env,
  // setting.json 固定在用户主目录，不跟随 MCODE_DATA_BASE_DIR；只隔离后者会把测试项目写进
  // 真实用户的设置，并在下一次运行时当成旧项目迁移进来。
  HOME: home,
  USERPROFILE: home,
  MCODE_DATA_BASE_DIR: home,
  NODE_PATH: "",
  NODE_OPTIONS: "",
  TERM: "xterm-256color",
};
let web;
let terminal;
try {
  await exec("tar", ["-xzf", resolve(archive), "-C", directory]);
  await mkdir(workspace);
  await mkdir(home);
  await exec(process.execPath, [runner, "--help"], { cwd: workspace, env });
  const version = (
    await exec(process.execPath, [runner, "--version"], { cwd: workspace, env })
  ).stdout.trim();
  const require = createRequire(join(root, "package.json"));
  const pty = require("node-pty");
  const runtimeCheck = join(root, "agent/check-tui.mjs");
  await writeFile(
    runtimeCheck,
    'import { runTui } from "@mcode/tui"; if (typeof runTui !== "function") throw new Error("Missing TUI export"); console.log("tui-runtime-ok");',
  );
  const imported = await exec(process.execPath, [runtimeCheck], { cwd: workspace, env });
  assert.match(imported.stdout, /tui-runtime-ok/);

  terminal = pty.spawn(process.execPath, [runner], { cwd: workspace, env, cols: 110, rows: 32 });
  let screen = "";
  let terminalExit;
  terminal.onData((data) => {
    screen += data;
  });
  const tuiExited = new Promise((done) =>
    terminal.onExit((event) => {
      terminalExit = event;
      done(event);
    }),
  );
  await until(
    () => {
      // 修复：TUI 渲染器会在相邻字符之间插入 SGR/光标定位序列，原始 PTY 输出里的提示词不连续；
      // 先去掉终端控制序列再匹配可见文本，避免界面已就绪却被判定为超时。
      const visible = stripVTControlCharacters(screen);
      return /Mcode/.test(visible) && /(?:登录|\/login|输入提示词|Type a prompt)/i.test(visible);
    },
    "TUI initialized render",
    () => stripVTControlCharacters(screen),
  );
  assert.equal(terminalExit, undefined, screen);
  assert.doesNotMatch(screen, /Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND/);
  // 保留真实键盘退出链路；不发送 prompt，不调用模型。
  terminal.write("\u0003");
  await setTimeout(200);
  if (!terminalExit) terminal.write("\u0003");
  const tuiExit = await Promise.race([
    tuiExited,
    setTimeout(8000).then(() => {
      throw new Error("TUI keyboard exit timed out");
    }),
  ]);
  assert.equal(tuiExit.exitCode, 0, screen);
  terminal = undefined;

  const { base, token, authHeaders, info } = await startWeb();
  assert.equal(info.workspaces[0].path, workspace);
  const html = await fetch(base);
  assert.equal(html.status, 200);
  assert.match(await html.text(), /<html/i);
  const { default: WebSocket } = await import(pathToFileURL(require.resolve("ws")).href);
  const socket = new WebSocket(new URL("ws", base.replace("http:", "ws:")), {
    headers: authHeaders,
  });
  await once(socket, "open");
  socket.close();
  await once(socket, "close");
  // 浏览器跨站 WebSocket（CSWSH）必须被拒绝。
  const crossSite = new WebSocket(new URL("ws", base.replace("http:", "ws:")), {
    headers: { ...authHeaders, origin: "https://evil.example" },
  });
  // 被拒绝的握手在 terminate 后还会触发 error；必须监听，否则成为未处理异常。
  crossSite.on("error", () => {});
  const [, crossSiteResponse] = await once(crossSite, "unexpected-response");
  assert.equal(crossSiteResponse.statusCode, 403);
  crossSite.terminate();
  const secondRoot = join(directory, "second-root");
  await mkdir(secondRoot);
  const { projectId } = await checkWebProjects({
    connection: { base, token, WebSocket },
    info,
    workspace,
    secondRoot,
  });
  await checkLibrary({ connection: { base, token, WebSocket }, dataDir: join(home, ".mcode") });
  await stopWeb();
  const configDir = join(home, ".mcode", "v2");
  await seedFormerOwnerData({ configDir, workspace });
  const restarted = await startWeb();
  await checkFormerOwnerAdopted({
    connection: { base: restarted.base, token: restarted.token, WebSocket },
    configDir,
    projectId,
  });
  await stopWeb();
  console.log(
    JSON.stringify({
      version,
      platform: process.platform,
      arch: process.arch,
      tui: "native import, initialized render, keyboard exit passed",
      web: "HTML, server-info, workspace, WebSocket, local projects, library parsing, former owner data, shutdown passed",
      isolated: true,
    }),
  );
} finally {
  terminal?.kill();
  web?.kill();
  await rm(directory, { recursive: true, force: true });
}

/** 启动发行包里的 Web 并等到带令牌的 API 可用。 */
async function startWeb() {
  let webOutput = "";
  const child = spawn(process.execPath, [runner, "--web", "--workspace", workspace, "--no-open"], {
    cwd: workspace,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  web = child;
  child.stdout.on("data", (data) => {
    webOutput += data;
  });
  child.stderr.on("data", (data) => {
    webOutput += data;
  });
  let base;
  let token = "";
  await until(
    () => {
      const match = webOutput.match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+\/)(?:\?token=(\S+))?/);
      base = match?.[1];
      token = match?.[2] ? decodeURIComponent(match[2]) : "";
      return Boolean(base);
    },
    "Web URL",
    () => webOutput,
  );
  // 3.15.3 起 Web 模式默认总是启用访问令牌；未带令牌的 API 请求必须被拒绝。
  assert.ok(token, "Web mode must print an access token by default");
  const authHeaders = { authorization: `Bearer ${token}` };
  let info;
  await until(
    async () => {
      try {
        const unauthorized = await fetch(new URL("api/server-info", base), {
          signal: AbortSignal.timeout(1000),
        });
        if (unauthorized.status !== 401) return false;
        const response = await fetch(new URL("api/server-info", base), {
          headers: authHeaders,
          signal: AbortSignal.timeout(1000),
        });
        if (!response.ok) return false;
        info = await response.json();
        return true;
      } catch {
        return false;
      }
    },
    "Web readiness",
    () => webOutput,
  );
  return { base, token, authHeaders, info };
}

async function stopWeb() {
  const exited = once(web, "exit");
  web.kill("SIGTERM");
  assert.deepEqual(await exited, [0, null]);
  web = undefined;
}

async function until(check, label, diagnostic) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    if (await check()) return;
    await setTimeout(100);
  }
  throw new Error(`${label} timed out:\n${diagnostic()}`);
}
