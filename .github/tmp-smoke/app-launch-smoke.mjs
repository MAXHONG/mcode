// 启动桌面应用，确认主窗口渲染、主进程和界面没有报错，并截图。只依赖 Node 内置模块。
// 用法：node app-launch-smoke.mjs <可执行文件> <截图路径> [其他启动参数…]
import { spawn, execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";

const [executable, screenshot, ...extra] = process.argv.slice(2);
const port = Number(process.env.CDP_PORT ?? 9333);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NODE_OPTIONS;
const app = spawn(executable, [`--remote-debugging-port=${port}`, ...extra], { env, stdio: ["ignore", "pipe", "pipe"] });
let log = "";
for (const stream of [app.stdout, app.stderr]) stream.on("data", (chunk) => (log += chunk));
let exited;
app.on("exit", (code, signal) => (exited = `${code} ${signal}`));
app.on("error", (error) => (exited = error.message));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const targets = async () => { try { return await (await fetch(`http://127.0.0.1:${port}/json/list`)).json(); } catch { return []; } };

async function inspect(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const pending = new Map();
  const problems = [];
  let id = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) pending.get(message.id)?.(message);
    if (message.method === "Runtime.exceptionThrown") problems.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
  };
  const send = (method, params = {}) => new Promise((resolve) => { pending.set(++id, resolve); socket.send(JSON.stringify({ id, method, params })); });
  await send("Runtime.enable");
  const evaluate = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true })).result?.result?.value;
  let text = "";
  for (let i = 0; i < 60 && text.length < 20; i++) { text = (await evaluate("document.body?.innerText ?? ''"))?.trim() ?? ""; await sleep(1000); }
  await sleep(8000);
  text = (await evaluate("document.body?.innerText ?? ''")).trim();
  const versions = await evaluate("navigator.userAgent");
  const shot = await Promise.race([send("Page.captureScreenshot", { format: "png" }), sleep(15000)]);
  if (shot?.result?.data) writeFileSync(screenshot, Buffer.from(shot.result.data, "base64"));
  socket.close();
  return { text, versions, problems, shot: Boolean(shot?.result?.data) };
}

let page;
for (let i = 0; i < 120 && !page && exited === undefined; i++) {
  page = (await targets()).find((target) => target.type === "page" && !target.url.startsWith("devtools:"));
  if (!page) await sleep(1000);
}
const failures = [];
if (!page) failures.push(`没有出现窗口（进程${exited === undefined ? "仍在运行" : `已退出：${exited}`}）`);
else {
  const result = await inspect(page);
  console.log(`窗口：${page.url}\n${result.versions}\n截图：${result.shot}\n文字：${JSON.stringify(result.text.slice(0, 600))}`);
  if (result.text.length < 20) failures.push("窗口没有渲染出内容");
  if (result.problems.length) failures.push(`界面异常：${result.problems.join("\n").slice(0, 2000)}`);
}
if (exited !== undefined) failures.push(`应用提前退出：${exited}`);
const fatal = log.split(/\r?\n/).filter((line) => /Cannot find module|ERR_MODULE_NOT_FOUND|ERR_DLOPEN_FAILED|Uncaught Exception|Unhandled Rejection|Uncaught/i.test(line));
if (fatal.length) failures.push(`主进程日志：${fatal.slice(0, 20).join("\n")}`);
if (exited === undefined) {
  if (process.platform === "win32") { try { execFileSync("taskkill", ["/pid", String(app.pid), "/t", "/f"], { stdio: "ignore" }); } catch {} } else app.kill("SIGKILL");
}
console.log(failures.length ? `FAIL\n${failures.join("\n")}\n--- 日志末尾 ---\n${log.slice(-6000)}` : "PASS\t应用启动正常");
process.exit(failures.length ? 1 : 0);
