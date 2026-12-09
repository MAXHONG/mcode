#!/usr/bin/env node
import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes, scrypt as scryptCallback } from "node:crypto";
import { access, chmod, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { homedir, networkInterfaces, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const RESTART_FOR_UPDATE_EXIT_CODE = 75;
const DEFAULT_UPDATE_BASE_URLS = [
  "https://mcode.hjh.im/download/latest",
  "https://github.com/MAXHONG/mcode/releases/latest/download",
];

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { version } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
const serverEntry = join(root, "server", "entry-http.js");
const webRoot = join(root, "web");
const agentEntry = join(root, "agent", "mcode.cjs");

const MIN_NODE_MAJOR = 24;

function usage() {
  return `Usage:
  mcode --web [--host <host>] [--port <port>] [--workspace <path>] [--open|--no-open] [--token <token>|--no-token]
  mcode update [--check]
  mcode passwd [--user <name>] [--reset]
  mcode --version

Web options:
  --host <host>       Listen address (default 127.0.0.1; use 0.0.0.0 for LAN access)
  --port <port>       Listen port (default: a free port)
  --workspace <path>  Project directory (default: current directory)
  --open / --no-open  Open a browser (default: only when listening on localhost)
  --token <token>     Use a fixed access token (env MCODE_WEB_TOKEN also works)
  --no-token          Disable the access token (only safe on a trusted single-user machine)

An access token is always generated unless --no-token is given. Open the printed
URL that contains ?token=...; the browser keeps it in a cookie afterwards.

Username / password sign-in (recommended):
  The first time you open the token URL, the page offers to create a username and
  password. Once set, the token URL can no longer sign a browser in; only the
  password can (scripts may still use "Authorization: Bearer <token>").
  mcode passwd            Set or change the username / password from the terminal
  mcode passwd --reset    Remove the password (fall back to the access token)
  Stored in ~/.mcode/v2/web-auth.json (MCODE_WEB_AUTH_FILE overrides).
  MCODE_WEB_PASSWORD_AUTH=0 disables password sign-in entirely.
`;
}

// 修复原因：Mcode 依赖 Node 24 的内置能力（node:sqlite 等），Ubuntu 24.04 默认的 Node 22
// 会在启动深处以晦涩的模块错误失败。这里在入口给出明确提示。
function assertNodeVersion() {
  const major = Number(process.versions.node.split(".")[0]);
  if (!Number.isInteger(major) || major < MIN_NODE_MAJOR) {
    throw new Error(
      `Mcode requires Node.js >= ${MIN_NODE_MAJOR} (current: ${process.versions.node}). ` +
        "Install Node.js 24 from https://nodejs.org/ and try again.",
    );
  }
}

function readArgValue(argv, arg, index) {
  if (arg.includes("=")) {
    return { nextIndex: index, value: arg.slice(arg.indexOf("=") + 1) };
  }
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`Missing value for ${arg}`);
  }
  return { nextIndex: index + 1, value };
}

function parseArgs(argv) {
  const options = {
    command: "serve",
    host: "127.0.0.1",
    open: undefined,
    port: undefined,
    token: undefined,
    tokenEnabled: undefined,
    workspace: process.cwd(),
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--help" || arg === "-h") {
      options.command = "help";
      continue;
    }
    if (arg === "--version" || arg === "-v") {
      options.command = "version";
      continue;
    }
    if (arg === "--host" || arg.startsWith("--host=")) {
      const parsed = readArgValue(argv, arg, index);
      options.host = parsed.value;
      index = parsed.nextIndex;
      continue;
    }
    if (arg === "--port" || arg.startsWith("--port=")) {
      const parsed = readArgValue(argv, arg, index);
      options.port = Number(parsed.value);
      if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535) {
        throw new Error("--port must be an integer between 0 and 65535");
      }
      index = parsed.nextIndex;
      continue;
    }
    if (arg === "--workspace" || arg.startsWith("--workspace=")) {
      const parsed = readArgValue(argv, arg, index);
      options.workspace = resolve(parsed.value);
      index = parsed.nextIndex;
      continue;
    }
    if (arg === "--open") {
      options.open = true;
      continue;
    }
    if (arg === "--no-open") {
      options.open = false;
      continue;
    }
    if (arg === "--token" || arg.startsWith("--token=")) {
      const parsed = readArgValue(argv, arg, index);
      options.token = parsed.value;
      options.tokenEnabled = true;
      index = parsed.nextIndex;
      continue;
    }
    if (arg === "--no-token") {
      options.tokenEnabled = false;
      continue;
    }
    throw new Error(`Unknown option "${arg}".\n${usage()}`);
  }

  return options;
}

function isLocalHost(host) {
  return host === "127.0.0.1" || host === "localhost" || host === "::1";
}

// 修复原因：旧行为只在监听非回环地址时生成令牌。本机 127.0.0.1 无令牌时，任何本机进程
// （以及在浏览器里运行的恶意网页，借助 DNS rebinding 等手段）都能直接调用 /api 与 /ws，
// 而这些接口可以执行终端命令、读写文件。因此默认总是启用令牌，`--no-token` 显式关闭。
function shouldProtectHost() {
  return true;
}

function createToken() {
  return randomBytes(24).toString("base64url");
}

function pickPort(host) {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, host, () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolvePort(port);
      });
    });
  });
}

function formatUrl(host, port, token) {
  const displayHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const base = `http://${displayHost}:${port}/`;
  return token ? `${base}?token=${encodeURIComponent(token)}` : base;
}

function networkUrls(port, token) {
  const urls = [];
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.internal || entry.family !== "IPv4") {
        continue;
      }
      const base = `http://${entry.address}:${port}/`;
      urls.push(token ? `${base}?token=${encodeURIComponent(token)}` : base);
    }
  }
  return urls;
}

function openBrowser(url) {
  const command =
    process.platform === "darwin" ? "open" : process.platform === "win32" ? "cmd" : "xdg-open";
  const args = process.platform === "win32" ? ["/c", "start", "", url] : [url];
  const child = spawn(command, args, {
    detached: true,
    stdio: "ignore",
  });
  child.unref();
}

async function assertRuntimeFiles() {
  for (const file of [serverEntry, agentEntry, webRoot]) {
    await access(file).catch((cause) => {
      throw new Error(`Missing runtime file: ${file}`, { cause });
    });
  }
}

async function serve(options) {
  await assertRuntimeFiles();
  const port = options.port && options.port > 0 ? options.port : await pickPort(options.host);
  const protect = options.tokenEnabled ?? shouldProtectHost(options.host);
  const envToken = process.env.MCODE_WEB_TOKEN?.trim() || undefined;
  const token = protect ? (options.token ?? envToken ?? createToken()) : "";
  if (!protect && !isLocalHost(options.host)) {
    console.warn(
      `Warning: --no-token with --host ${options.host} lets anyone on the network run commands as this user.`,
    );
  }
  const open = options.open ?? isLocalHost(options.host);
  const localUrl = formatUrl(options.host, port, token);

  const installDir = resolveInstallDir();
  const child = spawn(process.execPath, [serverEntry], {
    cwd: options.workspace,
    env: {
      ...process.env,
      PORT: String(port),
      MCODE_AGENT_SERVER_ARGS_JSON: JSON.stringify([agentEntry, "app-server", "--stdio"]),
      MCODE_AGENT_SERVER_COMMAND: process.execPath,
      MCODE_SERVER_HOST: options.host,
      MCODE_SERVER_WORKSPACE: options.workspace,
      MCODE_WEB_STATIC_ROOT: webRoot,
      MCODE_WEB_UPGRADE_ENABLED: "1",
      MCODE_DIST_HOME: installDir,
      // 显式关闭 token 时必须清空继承值，否则 --no-token 仍会开启后端鉴权。
      MCODE_SERVER_AUTH_TOKEN: token,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let shuttingDown = false;
  child.on("error", (error) => {
    console.error(`Unable to start Web server: ${error.message}`);
    process.exit(1);
  });

  child.stdout.on("data", (chunk) => process.stdout.write(chunk));
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));
  child.on("exit", (code, signal) => {
    if (shuttingDown) {
      process.exit(0);
    }
    // Web 端点击「重启应用更新」时以退出码 75 通知父进程：原地用同样参数无缝拉起新版本。
    if (code === RESTART_FOR_UPDATE_EXIT_CODE) {
      const nextEntry = join(installDir, "current", "bin", "mcode.mjs");
      const nextArgs = ["--web", "--host", options.host, "--port", String(port), "--workspace", options.workspace, "--no-open"];
      if (protect) {
        if (token) nextArgs.push("--token", token);
      } else {
        nextArgs.push("--no-token");
      }
      console.log(`\nRestarting Mcode Web with updated runtime (${nextEntry})...\n`);
      const nextChild = spawn(process.execPath, [nextEntry, ...nextArgs], {
        cwd: options.workspace,
        env: process.env,
        stdio: "inherit",
      });
      nextChild.on("exit", (nextCode) => process.exit(nextCode ?? 0));
      nextChild.on("error", (err) => {
        console.error(`Failed to restart updated Mcode Web: ${err.message}`);
        process.exit(1);
      });
      return;
    }
    if (signal) {
      process.exit(1);
    }
    process.exit(code ?? 0);
  });

  console.log("");
  console.log("Mcode Web is running");
  console.log(`Local:   ${localUrl}`);
  if (options.host === "0.0.0.0" || options.host === "::") {
    for (const url of networkUrls(port, token)) {
      console.log(`Network: ${url}`);
    }
  }
  console.log("Press Ctrl+C to stop.");
  console.log("");

  if (open) {
    setTimeout(() => openBrowser(localUrl), 500);
  }

  const shutdown = () => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    child.kill("SIGTERM");
    setTimeout(() => process.exit(0), 1500).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  if (process.stdin.isTTY) {
    process.stdin.setRawMode?.(true);
    process.stdin.resume();
    process.stdin.on("data", (chunk) => {
      if (chunk.includes(3)) {
        shutdown();
      }
    });
    process.stdin.on("error", () => {
      if (!shuttingDown) {
        shutdown();
      }
    });
  }
}

// ---- mcode passwd：与 packages/server/src/webPasswordAuth.ts 相同的存储格式 ----
function resolveWebAuthFile() {
  const custom = process.env.MCODE_WEB_AUTH_FILE?.trim();
  if (custom) return resolve(custom);
  const base = process.env.MCODE_DATA_BASE_DIR?.trim() || process.env.HOME?.trim() || homedir();
  return join(base, ".mcode", "v2", "web-auth.json");
}

function scryptAsync(password, salt, keyLength, params) {
  return new Promise((resolvePromise, reject) => {
    scryptCallback(password, salt, keyLength, { ...params, maxmem: 64 * 1024 * 1024 }, (error, key) =>
      error ? reject(error) : resolvePromise(key),
    );
  });
}

async function hashPassword(password) {
  const salt = randomBytes(16);
  const N = 16384;
  const r = 8;
  const p = 1;
  const hash = await scryptAsync(password, salt, 64, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

function promptHidden(question) {
  return new Promise((resolvePromise, reject) => {
    const stdin = process.stdin;
    if (!stdin.isTTY) {
      reject(new Error("mcode passwd needs an interactive terminal (or set MCODE_WEB_PASSWORD)."));
      return;
    }
    process.stdout.write(question);
    let value = "";
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = (chunk) => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          resolvePromise(value);
          return;
        }
        if (char === "\u0003") {
          stdin.setRawMode(false);
          process.stdout.write("\n");
          process.exit(130);
        }
        if (char === "\u007f" || char === "\b") value = value.slice(0, -1);
        else value += char;
      }
    };
    stdin.on("data", onData);
  });
}

function promptLine(question) {
  return new Promise((resolvePromise) => {
    process.stdout.write(question);
    process.stdin.resume();
    process.stdin.setEncoding("utf8");
    process.stdin.once("data", (chunk) => {
      process.stdin.pause();
      resolvePromise(String(chunk).split(/\r?\n/)[0].trim());
    });
  });
}

async function runPasswd(argv) {
  let user;
  let reset = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--reset") reset = true;
    else if (arg === "--user" || arg.startsWith("--user=")) {
      const parsed = readArgValue(argv, arg, index);
      user = parsed.value;
      index = parsed.nextIndex;
    } else if (arg === "--help" || arg === "-h") {
      console.log(usage());
      return;
    } else throw new Error(`Unknown option "${arg}".\n${usage()}`);
  }
  const filePath = resolveWebAuthFile();
  if (reset) {
    await rm(filePath, { force: true });
    console.log(`Removed ${filePath}. Browsers now sign in with the access token again.`);
    return;
  }
  const username = (user ?? process.env.MCODE_WEB_USER ?? (await promptLine("Username: "))).trim();
  if (!/^[A-Za-z0-9._@-]{1,64}$/.test(username)) {
    throw new Error("Username may only contain letters, digits and . _ @ - (1-64 characters).");
  }
  let password = process.env.MCODE_WEB_PASSWORD;
  if (!password) {
    password = await promptHidden("New password: ");
    const confirm = await promptHidden("Confirm password: ");
    if (password !== confirm) throw new Error("Passwords do not match.");
  }
  if (password.length < 8) throw new Error("Password must be at least 8 characters.");
  const file = {
    version: 1,
    username,
    passwordHash: await hashPassword(password),
    sessionSecret: randomBytes(32).toString("base64url"),
    updatedAt: new Date().toISOString(),
  };
  await mkdir(dirname(filePath), { recursive: true, mode: 0o700 });
  const tempPath = `${filePath}.${process.pid}.tmp`;
  await writeFile(tempPath, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
  await chmod(tempPath, 0o600);
  await rename(tempPath, filePath);
  console.log(`Saved ${filePath}. All existing browser sessions are signed out.`);
}

function resolveInstallDir() {
  const explicit = process.env.MCODE_DIST_HOME?.trim();
  if (explicit) return resolve(explicit);
  // 若当前运行在 <installDir>/releases/<version>，直接归属到该 installDir
  const parent = dirname(root);
  if (dirname(parent) && parent.endsWith("/releases")) {
    return dirname(parent);
  }
  return join(process.env.HOME?.trim() || homedir(), ".mcode", "runtime");
}

function compareSemver(a, b) {
  const pa = String(a).replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function fetchLatestReleaseManifest() {
  const custom = process.env.MCODE_DIST_BASE_URL?.trim();
  const bases = custom ? [custom.replace(/\/+$/, "")] : DEFAULT_UPDATE_BASE_URLS;
  let lastError;
  for (const base of bases) {
    try {
      const res = await fetch(`${base}/latest.json`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const manifest = await res.json();
      if (manifest?.version && manifest?.tarball) {
        return { base, manifest };
      }
    } catch (err) {
      lastError = err;
    }
  }
  throw new Error(
    `Failed to fetch latest Mcode release metadata: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

async function runUpdate(argv) {
  const checkOnly = argv.includes("--check");
  const { base, manifest } = await fetchLatestReleaseManifest();
  const latestVersion = String(manifest.version);
  if (compareSemver(latestVersion, version) <= 0) {
    console.log(`Mcode ${version} is already up to date.`);
    return;
  }
  console.log(`New Mcode version available: ${version} -> ${latestVersion}`);
  if (checkOnly) return;

  const tarballName = String(manifest.tarball);
  const isFlat = /\/(releases\/download|releases\/latest\/download|download\/latest)$/u.test(base);
  const archiveUrl = isFlat ? `${base}/${tarballName}` : `${base}/releases/${latestVersion}/${tarballName}`;
  console.log(`Downloading ${archiveUrl} ...`);
  const res = await fetch(archiveUrl, { signal: AbortSignal.timeout(180_000) });
  if (!res.ok) throw new Error(`Failed to download ${archiveUrl} (HTTP ${res.status})`);
  const bytes = Buffer.from(await res.arrayBuffer());

  if (manifest.sha256) {
    const actualSha = createHash("sha256").update(bytes).digest("hex");
    if (actualSha !== String(manifest.sha256).toLowerCase()) {
      throw new Error(`SHA-256 mismatch for ${tarballName} (expected ${manifest.sha256}, got ${actualSha})`);
    }
    console.log(`SHA-256 verified: ${actualSha}`);
  }

  const installDir = resolveInstallDir();
  const releasesDir = join(installDir, "releases");
  const targetDir = join(releasesDir, latestVersion);
  const stageDir = `${targetDir}.new-${process.pid}`;
  const archivePath = join(tmpdir(), `mcode-update-${process.pid}-${tarballName}`);
  try {
    await mkdir(releasesDir, { recursive: true });
    await writeFile(archivePath, bytes);
    await rm(stageDir, { recursive: true, force: true });
    await mkdir(stageDir, { recursive: true });
    await execFileAsync("tar", ["-xzf", archivePath, "-C", stageDir]);
    const extracted = join(stageDir, "mcode");
    await access(join(extracted, "bin", "mcode.mjs"));
    await rm(targetDir, { recursive: true, force: true });
    await rename(extracted, targetDir);
    const currentLink = join(installDir, "current");
    const tempLink = `${currentLink}.tmp-${process.pid}`;
    await rm(tempLink, { force: true });
    await symlink(targetDir, tempLink);
    await rename(tempLink, currentLink);
    console.log(`Mcode upgraded to ${latestVersion} (${targetDir})`);
  } finally {
    await rm(archivePath, { force: true }).catch(() => undefined);
    await rm(stageDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

try {
  const argv = process.argv.slice(2);
  assertNodeVersion();
  if (argv.length === 1 && ["--version", "-v"].includes(argv[0])) {
    console.log(version);
  } else if (argv[0] === "passwd") {
    await runPasswd(argv.slice(1));
  } else if (argv[0] === "update" || argv[0] === "upgrade") {
    await runUpdate(argv.slice(1));
  } else if (argv[0] === "--web") {
    const options = parseArgs(argv.slice(1));
    if (options.command === "help") console.log(usage());
    else if (options.command === "version") console.log(version);
    else await serve(options);
  } else {
    if (argv.length === 1 && ["--help", "-h"].includes(argv[0])) {
      console.log("Web mode: mcode --web [options] (mcode --web --help for details)");
      console.log("Upgrade:  mcode update [--check]\n");
    }
    // CLI 自启动子进程依赖 argv[1]；统一指向真正的 Agent 入口，保留 TTY 与所有原始参数。
    process.argv[1] = agentEntry;
    await import(pathToFileURL(agentEntry).href);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
