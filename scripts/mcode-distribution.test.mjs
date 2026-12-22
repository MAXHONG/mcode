import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import { test } from "node:test";
import { patchNodePtyPrebuilds } from "./mcode-distribution/assets.mjs";
import { installScriptSource } from "./mcode-distribution/installer.mjs";
import * as launcherUpdate from "./mcode-distribution/self-update.mjs";
import { writeUpdateSignatureModule } from "./mcode-distribution/update-signature-module.mjs";

const exec = promisify(execFile);
const runnerSource = new URL("./mcode-distribution/runner.mjs", import.meta.url);
const selfUpdateSource = new URL("./mcode-distribution/self-update.mjs", import.meta.url);

/** 构造一个可运行的发行包根目录（bin/ 与 build-mcode.mjs 布局一致 + 假 agent/server/web）。 */
async function createRuntimeRoot(root, version) {
  for (const name of ["bin", "agent", "web", "server"]) {
    await mkdir(join(root, name), { recursive: true });
  }
  await cp(runnerSource, join(root, "bin/mcode.mjs"));
  await cp(selfUpdateSource, join(root, "bin/self-update.mjs"));
  await writeUpdateSignatureModule(join(root, "bin/update-signature.mjs"));
  await writeFile(join(root, "package.json"), JSON.stringify({ type: "module", version }));
}

async function fixture(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mcode-distribution-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, "mcode");
  await createRuntimeRoot(root, "1.2.3");
  await writeFile(
    join(root, "agent/mcode.cjs"),
    `
process.stdout.write(JSON.stringify({ argv: process.argv.slice(2), entry: process.argv[1], cwd: process.cwd() }));
process.exitCode = Number(process.env.FIXTURE_EXIT_CODE || 0);
`,
  );
  await writeFile(
    join(root, "server/entry-http.js"),
    `
import { writeFile } from 'node:fs/promises';
await writeFile(process.env.FIXTURE_WEB_RESULT, JSON.stringify({
  cwd: process.cwd(), port: process.env.PORT, host: process.env.MCODE_SERVER_HOST,
  workspace: process.env.MCODE_SERVER_WORKSPACE, staticRoot: process.env.MCODE_WEB_STATIC_ROOT,
  command: process.env.MCODE_AGENT_SERVER_COMMAND, args: JSON.parse(process.env.MCODE_AGENT_SERVER_ARGS_JSON),
  token: process.env.MCODE_SERVER_AUTH_TOKEN,
}));
process.on('SIGTERM', () => process.exit(0));
setInterval(() => {}, 1000);
`,
  );
  return { directory, root, runner: join(root, "bin/mcode.mjs") };
}

test("default launch and CLI arguments reuse the Agent entry without starting Web", async (t) => {
  const { runner, root, directory } = await fixture(t);
  for (const args of [[], ["tui"], ["--prompt", "--web"], ["app-server", "--stdio"]]) {
    const result = await exec(process.execPath, [runner, ...args], { cwd: directory });
    assert.deepEqual(JSON.parse(result.stdout), {
      argv: args,
      entry: join(root, "agent/mcode.cjs"),
      cwd: directory,
    });
  }
  await assert.rejects(
    exec(process.execPath, [runner], { env: { ...process.env, FIXTURE_EXIT_CODE: "17" } }),
    (error) => error.code === 17,
  );
});

test("help exposes Web mode and preserves CLI help; version uses the distribution", async (t) => {
  const { runner } = await fixture(t);
  assert.equal((await exec(process.execPath, [runner, "--version"])).stdout.trim(), "1.2.3");
  const help = (await exec(process.execPath, [runner, "--help"])).stdout;
  assert.match(help, /mcode --web/);
  assert.match(help, /"argv":\["--help"\]/);
  const webHelp = (await exec(process.execPath, [runner, "--web", "--help"])).stdout;
  assert.match(webHelp, /--workspace/);
  assert.doesNotMatch(webHelp, /"argv"/);
  await assert.rejects(exec(process.execPath, [runner, "--web", "--unknown"]), /Unknown option/);
  await assert.rejects(
    exec(process.execPath, [runner, "--web", "--port", "NaN"]),
    /--port must be an integer/,
  );
});

test("Web startup errors preserve a failing exit code", async (t) => {
  const { runner, directory, root } = await fixture(t);
  await assert.rejects(
    exec(process.execPath, [
      runner,
      "--web",
      "--workspace",
      join(directory, "missing"),
      "--no-open",
    ]),
    /Unable to start Web server/,
  );
  await rm(join(root, "server/entry-http.js"));
  await assert.rejects(
    exec(process.execPath, [runner, "--web", "--no-open"]),
    /Missing runtime file/,
  );
});

test("Web mode passes its runtime configuration and terminates its child on shutdown", async (t) => {
  const { directory, runner, root } = await fixture(t);
  const resultPath = join(directory, "web-result.json");
  const child = spawn(
    process.execPath,
    [
      runner,
      "--web",
      "--workspace",
      directory,
      "--host",
      "127.0.0.1",
      "--port",
      "3041",
      "--no-open",
      "--no-token",
    ],
    {
      env: {
        ...process.env,
        FIXTURE_WEB_RESULT: resultPath,
        MCODE_SERVER_AUTH_TOKEN: "stale-token",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  t.after(() => {
    if (child.exitCode === null) child.kill();
  });
  let result;
  for (let attempt = 0; attempt < 100; attempt++) {
    result = await readFile(resultPath, "utf8")
      .then(JSON.parse)
      .catch(() => undefined);
    if (result) break;
    await setTimeout(20);
  }
  assert.deepEqual(result, {
    cwd: directory,
    port: "3041",
    host: "127.0.0.1",
    workspace: directory,
    staticRoot: join(root, "web"),
    command: process.execPath,
    args: [join(root, "agent/mcode.cjs"), "app-server", "--stdio"],
    token: "",
  });
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  assert.deepEqual(await exited, [0, null]);
});

async function startWebAndReadConfig(t, extraArgs, extraEnv = {}) {
  const { directory, runner } = await fixture(t);
  const resultPath = join(directory, "web-result.json");
  const child = spawn(
    process.execPath,
    [runner, "--web", "--workspace", directory, "--port", "3042", "--no-open", ...extraArgs],
    {
      env: { ...process.env, FIXTURE_WEB_RESULT: resultPath, ...extraEnv },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stdout = "";
  child.stdout.on("data", (chunk) => {
    stdout += chunk;
  });
  t.after(() => {
    if (child.exitCode === null) child.kill();
  });
  let result;
  for (let attempt = 0; attempt < 100; attempt++) {
    result = await readFile(resultPath, "utf8")
      .then(JSON.parse)
      .catch(() => undefined);
    if (result) break;
    await setTimeout(20);
  }
  const exited = once(child, "exit");
  child.kill("SIGTERM");
  await exited;
  return { result, stdout };
}

test("Web mode generates an access token by default even on localhost", async (t) => {
  const { result, stdout } = await startWebAndReadConfig(t, ["--host", "127.0.0.1"]);
  assert.match(result.token, /^[A-Za-z0-9_-]{24,}$/);
  assert.ok(stdout.includes(`?token=${encodeURIComponent(result.token)}`), stdout);
});

test("Web mode accepts a fixed token from MCODE_WEB_TOKEN", async (t) => {
  const { result } = await startWebAndReadConfig(t, [], { MCODE_WEB_TOKEN: "fixed-token-123" });
  assert.equal(result.token, "fixed-token-123");
});

async function makeInstallerFixture(t, { layout }) {
  const { directory, root } = await fixture(t);
  const downloads = join(directory, "downloads");
  const tarballName = "mcode-1.2.3.tar.gz";
  const releaseDir = layout === "github" ? downloads : join(downloads, "releases/1.2.3");
  await mkdir(releaseDir, { recursive: true });
  const tarball = join(releaseDir, tarballName);
  await exec("tar", ["-czf", tarball, "-C", directory, "mcode"]);
  const sha256 = createHash("sha256")
    .update(await readFile(tarball))
    .digest("hex");
  const baseUrl =
    layout === "github" ? `file://${downloads}/releases/latest/download/` : `file://${downloads}/`;
  if (layout === "github") {
    // 模拟 GitHub 的扁平资产路径 <repo>/releases/latest/download/<asset>
    const flat = join(downloads, "releases/latest/download");
    await mkdir(flat, { recursive: true });
    await cp(tarball, join(flat, tarballName));
  }
  const latestDir = layout === "github" ? join(downloads, "releases/latest/download") : downloads;
  await writeFile(
    join(latestDir, "latest.json"),
    JSON.stringify({ version: "1.2.3", tarball: tarballName, sha256 }),
  );
  return { directory, root, downloads, baseUrl, tarball, sha256, latestDir };
}

async function runInstaller(directory, baseUrl, env = {}) {
  const installer = join(directory, "install.sh");
  await writeFile(installer, installScriptSource(baseUrl));
  const installRoot = join(directory, "installed");
  const bin = join(directory, "bin");
  const result = await exec("sh", [installer], {
    env: {
      ...process.env,
      MCODE_DIST_BASE_URL: baseUrl,
      MCODE_DIST_HOME: installRoot,
      MCODE_DIST_BIN_DIR: bin,
      ...env,
    },
  });
  return { ...result, bin, installRoot };
}

test("installer verifies SHA-256 and supports the GitHub Releases flat layout", async (t) => {
  const { directory, root, baseUrl } = await makeInstallerFixture(t, { layout: "github" });
  const { stdout, bin } = await runInstaller(directory, baseUrl);
  assert.match(stdout, /SHA-256 verified/);
  await rm(root, { recursive: true });
  const result = await exec(join(bin, "mcode"), [], { cwd: directory });
  assert.deepEqual(JSON.parse(result.stdout).argv, []);
});

test("installer supports the Mcode website download/latest flat layout", async (t) => {
  const { directory, root, downloads, tarball, sha256 } = await makeInstallerFixture(t, {
    layout: "selfhosted",
  });
  // 模拟官网 https://mcode.hjh.im/download/latest/<asset>
  const flat = join(downloads, "download/latest");
  await mkdir(flat, { recursive: true });
  await cp(tarball, join(flat, "mcode-1.2.3.tar.gz"));
  await writeFile(
    join(flat, "latest.json"),
    JSON.stringify({ version: "1.2.3", tarball: "mcode-1.2.3.tar.gz", sha256 }),
  );
  const { stdout, bin } = await runInstaller(directory, `file://${downloads}/download/latest/`);
  assert.match(stdout, /SHA-256 verified/);
  await rm(root, { recursive: true });
  const result = await exec(join(bin, "mcode"), [], { cwd: directory });
  assert.deepEqual(JSON.parse(result.stdout).argv, []);
});

test("installer rejects an archive whose SHA-256 does not match latest.json", async (t) => {
  const { directory, baseUrl, latestDir } = await makeInstallerFixture(t, { layout: "github" });
  await writeFile(
    join(latestDir, "latest.json"),
    JSON.stringify({ version: "1.2.3", tarball: "mcode-1.2.3.tar.gz", sha256: "0".repeat(64) }),
  );
  await assert.rejects(runInstaller(directory, baseUrl), /SHA-256 mismatch/);
});

test("installer installs an offline archive via MCODE_DIST_ARCHIVE", async (t) => {
  const { directory, root, tarball, sha256 } = await makeInstallerFixture(t, {
    layout: "selfhosted",
  });
  const { stdout, bin } = await runInstaller(directory, "file:///nonexistent/", {
    MCODE_DIST_ARCHIVE: tarball,
    MCODE_DIST_SHA256: sha256,
  });
  assert.match(stdout, /Mcode 1\.2\.3 installed/);
  assert.match(stdout, /SHA-256 verified/);
  await rm(root, { recursive: true });
  const result = await exec(join(bin, "mcode"), ["--web", "--help"]);
  assert.match(result.stdout, /mcode --web/);
});

test("installer refuses Node.js older than 24", async (t) => {
  const { directory, baseUrl } = await makeInstallerFixture(t, { layout: "github" });
  const fakeBin = join(directory, "fake-node-bin");
  await mkdir(fakeBin, { recursive: true });
  await writeFile(
    join(fakeBin, "node"),
    `#!/bin/sh\nif [ "$1" = "-p" ]; then echo 22; exit 0; fi\nif [ "$1" = "-v" ]; then echo v22.0.0; exit 0; fi\nexec "${process.execPath}" "$@"\n`,
  );
  await chmod(join(fakeBin, "node"), 0o755);
  await assert.rejects(
    runInstaller(directory, baseUrl, { PATH: `${fakeBin}:${process.env.PATH}` }),
    /Node\.js >= 24 is required/,
  );
});

test("installer creates mcode and the installed command defaults to CLI", async (t) => {
  const { directory, root } = await fixture(t);
  const downloads = join(directory, "downloads");
  const releaseDir = join(downloads, "releases/1.2.3");
  await mkdir(releaseDir, { recursive: true });
  await exec("tar", ["-czf", join(releaseDir, "mcode-1.2.3.tar.gz"), "-C", directory, "mcode"]);
  await writeFile(
    join(downloads, "latest.json"),
    JSON.stringify({ version: "1.2.3", tarball: "mcode-1.2.3.tar.gz" }),
  );
  const installer = join(directory, "install.sh");
  await writeFile(installer, installScriptSource(`file://${downloads}/`));
  const installRoot = join(directory, "installed");
  const bin = join(directory, "bin");
  await exec("sh", [installer], {
    env: {
      ...process.env,
      MCODE_DIST_BASE_URL: `file://${downloads}/`,
      MCODE_DIST_HOME: installRoot,
      MCODE_DIST_BIN_DIR: bin,
    },
  });
  await rm(root, { recursive: true });
  const result = await exec(join(bin, "mcode"), [], { cwd: directory });
  assert.deepEqual(JSON.parse(result.stdout).argv, []);
  const webHelp = await exec(join(bin, "mcode"), ["--web", "--help"]);
  assert.match(webHelp.stdout, /mcode --web/);
});

test("node-pty prebuild patch keeps the official native that matches the official JS", async (t) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mcode-distribution-pty-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const prebuilds = join(directory, "node_modules/node-pty/prebuilds");
  await mkdir(join(prebuilds, "darwin-arm64"), { recursive: true });
  await writeFile(join(prebuilds, "darwin-arm64/pty.node"), "official-1.1.0");
  await patchNodePtyPrebuilds(directory);
  // Bug 回归：旧补丁用平台包 1.2.0-beta.10 的 darwin native 覆盖官方 1.1.0 native，
  // 官方 JS 只传 3 个 resize 参数，新 native 要 5 个，macOS 终端 resize 必然失败。
  assert.equal(await readFile(join(prebuilds, "darwin-arm64/pty.node"), "utf8"), "official-1.1.0");
  // 官方包缺失的平台仍由平台包补齐。
  assert.ok((await readFile(join(prebuilds, "linux-x64/pty.node"))).length > 0);
});

// ───────────────────────── 自升级：manifest 校验与 SemVer（启动器与服务端同一组用例） ─────────────────────────

const serverReleaseManifest = await import(
  new URL("../packages/server/src/web-self-update/releaseManifest.ts", import.meta.url).href
);
const updateRuleImplementations = [
  ["launcher self-update.mjs", launcherUpdate],
  ["server web-self-update", serverReleaseManifest],
];
const VALID_SHA = "a".repeat(64);

const semverOrderVectors = [
  // Bug 回归：旧实现 split(".") + parseInt 把 4.3.0-beta.1 判为大于 4.3.0、rc.2 大于 rc.10。
  ["4.3.0-beta.1", "4.3.0", -1],
  ["4.3.0-rc.2", "4.3.0-rc.10", -1],
  ["4.3.0-rc.10", "4.3.0", -1],
  ["1.0.0-alpha", "1.0.0-alpha.1", -1],
  ["1.0.0-alpha.1", "1.0.0-alpha.beta", -1],
  ["1.0.0-alpha.beta", "1.0.0-beta", -1],
  ["1.0.0-beta.2", "1.0.0-beta.11", -1],
  ["1.0.0-rc.1", "1.0.0", -1],
  ["1.0.0-1", "1.0.0-alpha", -1],
  ["4.10.0", "4.9.99", 1],
  ["10.0.0", "9.99.99", 1],
  ["4.2.0", "4.2.0", 0],
  ["4.2.0-rc.1", "4.2.0-rc.1", 0],
  ["99999999999999999999.0.0", "99999999999999999998.0.0", 1],
];

test("SemVer precedence follows SemVer 2.0.0 for both implementations", () => {
  for (const [name, impl] of updateRuleImplementations) {
    for (const [a, b, expected] of semverOrderVectors) {
      assert.equal(impl.compareSemver(a, b), expected, `${name}: compare(${a}, ${b})`);
      assert.equal(impl.compareSemver(b, a), -expected || 0, `${name}: compare(${b}, ${a})`);
    }
    assert.ok(Number.isNaN(impl.compareSemver("4.2", "4.2.0")), name);
    assert.equal(impl.isNewerVersion("4.3.0", "v4.2.0"), true, name);
    assert.equal(impl.isNewerVersion("4.2.1-rc.1", "4.2.1"), false, name);
    assert.equal(impl.isNewerVersion("4.2.1-rc.1", "4.2.0"), true, name);
    assert.equal(impl.isNewerVersion("4.2.0", "4.2.0"), false, name);
    assert.equal(impl.isNewerVersion("garbage", "4.2.0"), false, name);
  }
});

const manifestVectors = [
  [{ version: "4.3.0", tarball: "mcode-4.3.0.tar.gz", sha256: VALID_SHA }, true],
  [
    {
      version: " 4.3.0-rc.2 ",
      tarball: "mcode-4.3.0-rc.2.tar.gz",
      sha256: VALID_SHA.toUpperCase(),
    },
    true,
  ],
  // Bug 回归：旧 `mcode update` 在缺少 sha256 时仍然安装。
  [{ version: "4.3.0", tarball: "mcode-4.3.0.tar.gz" }, false, /sha256/],
  [{ version: "4.3.0", tarball: "mcode-4.3.0.tar.gz", sha256: "abc" }, false, /sha256/],
  [{ version: "4.3.0", tarball: "mcode-4.3.0.tar.gz", sha256: "g".repeat(64) }, false, /sha256/],
  // Bug 回归：未校验的 version 曾直接用于 rm(releases/<version>, { recursive: true })。
  [
    { version: "../../etc", tarball: "mcode-../../etc.tar.gz", sha256: VALID_SHA },
    false,
    /version/,
  ],
  [{ version: "4.3.0/../../x", tarball: "x.tar.gz", sha256: VALID_SHA }, false, /version/],
  [{ version: "v4.3.0", tarball: "mcode-v4.3.0.tar.gz", sha256: VALID_SHA }, false, /version/],
  [{ version: "04.3.0", tarball: "mcode-04.3.0.tar.gz", sha256: VALID_SHA }, false, /version/],
  [{ version: "4.3", tarball: "mcode-4.3.tar.gz", sha256: VALID_SHA }, false, /version/],
  [
    { version: "4.3.0+build.1", tarball: "mcode-4.3.0+build.1.tar.gz", sha256: VALID_SHA },
    false,
    /version/,
  ],
  [{ version: `4.3.0-${"a".repeat(80)}`, tarball: "x", sha256: VALID_SHA }, false, /version/],
  [{ version: 430, tarball: "mcode-430.tar.gz", sha256: VALID_SHA }, false, /version/],
  [{ version: "4.3.0", tarball: "../mcode-4.3.0.tar.gz", sha256: VALID_SHA }, false, /tarball/],
  [{ version: "4.3.0", tarball: "sub/mcode-4.3.0.tar.gz", sha256: VALID_SHA }, false, /tarball/],
  [{ version: "4.3.0", tarball: "sub\\mcode-4.3.0.tar.gz", sha256: VALID_SHA }, false, /tarball/],
  [{ version: "4.3.0", tarball: "mcode-4.2.0.tar.gz", sha256: VALID_SHA }, false, /tarball/],
  [{ version: "4.3.0", tarball: "evil.sh", sha256: VALID_SHA }, false, /tarball/],
  [null, false, /object/],
  [["4.3.0"], false, /object/],
];

test("release manifest admission is identical for mcode update and Web self-update", () => {
  for (const [name, impl] of updateRuleImplementations) {
    for (const [raw, ok, reason] of manifestVectors) {
      const result = impl.validateReleaseManifest(raw);
      assert.equal(result.ok, ok, `${name}: ${JSON.stringify(raw)} -> ${JSON.stringify(result)}`);
      if (ok) {
        assert.equal(result.manifest.version, raw.version.trim());
        assert.equal(result.manifest.tarball, `mcode-${raw.version.trim()}.tar.gz`);
        assert.equal(result.manifest.sha256, raw.sha256.toLowerCase());
      } else {
        assert.match(result.reason, reason, `${name}: ${JSON.stringify(raw)}`);
      }
    }
    const manifest = { version: "4.3.0", tarball: "mcode-4.3.0.tar.gz", sha256: VALID_SHA };
    assert.equal(
      impl.resolveArchiveUrl("https://mcode.hjh.im/download/latest/", manifest),
      "https://mcode.hjh.im/download/latest/mcode-4.3.0.tar.gz",
    );
    assert.equal(
      impl.resolveArchiveUrl("https://github.com/o/r/releases/latest/download", manifest),
      "https://github.com/o/r/releases/latest/download/mcode-4.3.0.tar.gz",
    );
    assert.equal(
      impl.resolveArchiveUrl("https://downloads.example.com/mcode", manifest),
      "https://downloads.example.com/mcode/releases/4.3.0/mcode-4.3.0.tar.gz",
    );
  }
  assert.throws(
    () => launcherUpdate.resolveReleaseTargetDir("/tmp/releases", "../x"),
    /invalid version/,
  );
  assert.equal(
    launcherUpdate.resolveReleaseTargetDir("/tmp/releases", "4.3.0"),
    "/tmp/releases/4.3.0",
  );
});

// ───────────────────────── 自升级：下载、安装与清理 ─────────────────────────

async function startStaticServer(t, directory, { stallPath } = {}) {
  const server = createServer(async (req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    if (stallPath && pathname === stallPath) {
      // 发送响应头和少量数据后不再发送，模拟下载中途卡死。
      res.writeHead(200, { "content-length": "1000000" });
      res.write(Buffer.alloc(1024));
      return;
    }
    try {
      const body = await readFile(join(directory, pathname));
      res.writeHead(200, { "content-length": String(body.length) });
      res.end(body);
    } catch {
      res.writeHead(404);
      res.end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections?.();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function buildReleaseTarball(directory, version, outDir) {
  const source = join(directory, `release-src-${version}`);
  await createRuntimeRoot(join(source, "mcode"), version);
  await mkdir(outDir, { recursive: true });
  const tarball = join(outDir, `mcode-${version}.tar.gz`);
  await exec("tar", ["-czf", tarball, "-C", source, "mcode"]);
  const sha256 = createHash("sha256")
    .update(await readFile(tarball))
    .digest("hex");
  return { tarball, sha256 };
}

async function makeUpdateFeed(t, manifest) {
  const { directory, runner } = await fixture(t);
  const feed = join(directory, "feed");
  const { sha256 } = await buildReleaseTarball(directory, "1.3.0", join(feed, "releases/1.3.0"));
  await writeFile(join(feed, "latest.json"), JSON.stringify(manifest({ sha256 })));
  const baseUrl = await startStaticServer(t, feed);
  const installDir = join(directory, "installed");
  const env = { ...process.env, MCODE_DIST_BASE_URL: baseUrl, MCODE_DIST_HOME: installDir };
  return { directory, runner, installDir, env, sha256, feed };
}

test("mcode update refuses manifests without sha256 or with unsafe version/tarball", async (t) => {
  for (const manifest of [
    () => ({ version: "1.3.0", tarball: "mcode-1.3.0.tar.gz" }),
    ({ sha256 }) => ({ version: "../../outside", tarball: "mcode-1.3.0.tar.gz", sha256 }),
    ({ sha256 }) => ({ version: "1.3.0", tarball: "../mcode-1.3.0.tar.gz", sha256 }),
  ]) {
    const { runner, installDir, env } = await makeUpdateFeed(t, manifest);
    await assert.rejects(
      exec(process.execPath, [runner, "update"], { env }),
      (error) => /rejected manifest/.test(error.stderr) && error.code === 1,
    );
    await assert.rejects(readdir(join(installDir, "releases")), { code: "ENOENT" });
  }
});

test("mcode update treats a prerelease of the current version as older", async (t) => {
  const { runner, env } = await makeUpdateFeed(t, ({ sha256 }) => ({
    version: "1.2.3-rc.1",
    tarball: "mcode-1.2.3-rc.1.tar.gz",
    sha256,
  }));
  const { stdout } = await exec(process.execPath, [runner, "update"], { env });
  assert.match(stdout, /1\.2\.3 is already up to date/);
});

test("mcode update rejects a checksum mismatch without switching current", async (t) => {
  const { runner, installDir, env } = await makeUpdateFeed(t, () => ({
    version: "1.3.0",
    tarball: "mcode-1.3.0.tar.gz",
    sha256: "0".repeat(64),
  }));
  await assert.rejects(exec(process.execPath, [runner, "update"], { env }), /SHA-256 mismatch/);
  await assert.rejects(readlink(join(installDir, "current")), { code: "ENOENT" });
});

test("mcode update installs a verified release, switches current and prunes old releases", async (t) => {
  const { runner, installDir, env, sha256 } = await makeUpdateFeed(t, ({ sha256: sum }) => ({
    version: "1.3.0",
    tarball: "mcode-1.3.0.tar.gz",
    sha256: sum,
  }));
  const releases = join(installDir, "releases");
  for (const old of ["1.0.0", "1.1.0", "1.2.0", "1.2.0-rc.1"]) {
    await mkdir(join(releases, old), { recursive: true });
  }
  await mkdir(join(releases, ".stage-keep-me"), { recursive: true });
  await writeFile(join(releases, "notes.txt"), "user file");
  await symlink(join(releases, "1.2.0"), join(installDir, "current"));
  const { stdout } = await exec(process.execPath, [runner, "update"], { env });
  assert.match(stdout, new RegExp(`SHA-256 verified: ${sha256}`));
  assert.match(stdout, /Mcode upgraded to 1\.3\.0/);
  assert.equal(await readlink(join(installDir, "current")), join(releases, "1.3.0"));
  assert.equal(
    JSON.parse(await readFile(join(releases, "1.3.0/package.json"), "utf8")).version,
    "1.3.0",
  );
  // 只保留新版本与上一个 current；非版本条目（暂存目录、用户文件）不动。
  assert.deepEqual((await readdir(releases)).sort(), [
    ".stage-keep-me",
    "1.2.0",
    "1.3.0",
    "notes.txt",
  ]);
  const installed = await exec(process.execPath, [
    join(installDir, "current/bin/mcode.mjs"),
    "--version",
  ]);
  assert.equal(installed.stdout.trim(), "1.3.0");
});

test("downloads stream to disk with SHA-256 and fail on an idle timeout instead of a total timeout", async (t) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "mcode-download-")));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const payload = Buffer.alloc(3 * 1024 * 1024, 7);
  await writeFile(join(directory, "blob.bin"), payload);
  const baseUrl = await startStaticServer(t, directory, { stallPath: "/stall.bin" });
  const progress = [];
  const result = await launcherUpdate.downloadArchiveWithSha256(
    `${baseUrl}/blob.bin`,
    join(directory, "out.bin"),
    { onProgress: (p) => progress.push(p.transferredBytes) },
  );
  assert.equal(result.sha256, createHash("sha256").update(payload).digest("hex"));
  assert.equal(result.transferredBytes, payload.length);
  assert.ok(progress.length >= 1 && progress.at(-1) === payload.length);
  assert.deepEqual(await readFile(join(directory, "out.bin")), payload);
  const started = Date.now();
  await assert.rejects(
    launcherUpdate.downloadArchiveWithSha256(`${baseUrl}/stall.bin`, join(directory, "stall.out"), {
      idleTimeoutMs: 300,
    }),
    /Download stalled: no data received/,
  );
  assert.ok(Date.now() - started < 5_000);
  await assert.rejects(
    launcherUpdate.downloadArchiveWithSha256(`${baseUrl}/blob.bin`, join(directory, "big.out"), {
      maxBytes: 1024,
    }),
    /too large/,
  );
});

// ───────────────────────── Web 升级重启：单一监管者替换子进程 ─────────────────────────

function restartingServerSource(tag) {
  return `
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
const dir = process.env.FIXTURE_MARKER_DIR;
const record = (event) => appendFileSync(dir + "/events.log", JSON.stringify({ tag: ${JSON.stringify(tag)}, pid: process.pid, ppid: process.ppid, ...event }) + "\\n");
record({
  event: "start",
  token: process.env.MCODE_SERVER_AUTH_TOKEN,
  supervised: process.env.MCODE_WEB_SUPERVISED ?? null,
  webToken: process.env.MCODE_WEB_TOKEN ?? null,
  supervisorRoot: process.env.MCODE_WEB_SUPERVISOR_ROOT ?? null,
});
const marker = dir + "/" + ${JSON.stringify(tag)} + ".restarted";
if (!existsSync(marker)) {
  writeFileSync(marker, "");
  setTimeout(() => process.exit(75), 50);
} else {
  process.on("SIGTERM", () => { record({ event: "sigterm" }); process.exit(0); });
  setInterval(() => {}, 1000);
}
`;
}

async function readEvents(markerDir) {
  const raw = await readFile(join(markerDir, "events.log"), "utf8").catch(() => "");
  return raw
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

async function waitFor(check, label, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await setTimeout(50);
  }
  throw new Error(`${label} timed out`);
}

async function psField(pid, field) {
  const { stdout } = await exec("ps", ["-o", `${field}=`, "-p", String(pid)]);
  return stdout.trim();
}

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test("Web upgrade restarts replace the child inside one supervisor and SIGTERM stops the new version", async (t) => {
  const { directory, root, runner } = await fixture(t);
  const markerDir = join(directory, "markers");
  await mkdir(markerDir);
  await writeFile(join(root, "server/entry-http.js"), restartingServerSource("v1"));
  // current 指向已安装的新版本发行包（第二次升级后仍指向它，用来验证不会逐层嵌套）。
  const installDir = join(directory, "installed");
  const nextRoot = join(installDir, "releases/2.0.0");
  await createRuntimeRoot(nextRoot, "2.0.0");
  await writeFile(join(nextRoot, "agent/mcode.cjs"), "");
  await writeFile(join(nextRoot, "server/entry-http.js"), restartingServerSource("v2"));
  await symlink(nextRoot, join(installDir, "current"));

  const supervisor = spawn(
    process.execPath,
    [runner, "--web", "--workspace", directory, "--host", "127.0.0.1", "--no-open"],
    {
      env: {
        ...process.env,
        FIXTURE_MARKER_DIR: markerDir,
        MCODE_DIST_HOME: installDir,
        MCODE_WEB_TOKEN: "",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  supervisor.stdout.on("data", (chunk) => (output += chunk));
  supervisor.stderr.on("data", (chunk) => (output += chunk));
  t.after(() => {
    if (supervisor.exitCode === null) supervisor.kill("SIGKILL");
  });

  // v1 server → 75 → 监管者拉起 v2 启动器 → v2 server → 75 → 被监管启动器退出 75 → 监管者再次拉起 → v2 常驻
  const events = await waitFor(async () => {
    const list = await readEvents(markerDir);
    return list.filter((e) => e.event === "start").length >= 3 ? list : null;
  }, "three server starts");
  const starts = events.filter((e) => e.event === "start");
  assert.deepEqual(
    starts.map((e) => e.tag),
    ["v1", "v2", "v2"],
    output,
  );
  const token = output.match(/\?token=([^\s]+)/)?.[1];
  assert.ok(token, output);
  const final = starts[2];
  // 首个 server 直接挂在监管者下；新版本 server 的父进程是被监管的启动器，后者的父进程仍是监管者。
  assert.equal(starts[0].ppid, supervisor.pid);
  const launcherPid = final.ppid;
  assert.notEqual(launcherPid, supervisor.pid);
  assert.equal(Number(await psField(launcherPid, "ppid")), supervisor.pid, "no nested runner");
  assert.ok(!isAlive(starts[1].ppid) || starts[1].ppid === launcherPid);
  // token 通过环境变量传递：新 server 拿到同一个 token，命令行里看不到；内部监管变量不泄漏给 server。
  assert.equal(final.token, decodeURIComponent(token));
  const launcherArgs = await psField(launcherPid, "args");
  assert.doesNotMatch(launcherArgs, new RegExp(decodeURIComponent(token).replace(/[-]/g, "\\-")));
  assert.doesNotMatch(launcherArgs, /--token/);
  assert.match(launcherArgs, /--web/);
  assert.equal(final.supervised, null);
  assert.equal(final.webToken, null);
  assert.equal(final.supervisorRoot, root);

  const exited = once(supervisor, "exit");
  supervisor.kill("SIGTERM");
  assert.deepEqual(await exited, [0, null]);
  await waitFor(() => !isAlive(final.pid) && !isAlive(launcherPid), "new version stopped", 3_000);
  const after = await readEvents(markerDir);
  assert.ok(
    after.some((e) => e.event === "sigterm" && e.pid === final.pid),
    JSON.stringify(after),
  );
});

test("Web upgrade restart falls back to the current server when the new entry is missing", async (t) => {
  const { directory, root, runner } = await fixture(t);
  const markerDir = join(directory, "markers");
  await mkdir(markerDir);
  await writeFile(join(root, "server/entry-http.js"), restartingServerSource("v1"));
  const supervisor = spawn(
    process.execPath,
    [runner, "--web", "--workspace", directory, "--no-open", "--no-token"],
    {
      env: {
        ...process.env,
        FIXTURE_MARKER_DIR: markerDir,
        MCODE_DIST_HOME: join(directory, "none"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  supervisor.stderr.on("data", (chunk) => (output += chunk));
  t.after(() => {
    if (supervisor.exitCode === null) supervisor.kill("SIGKILL");
  });
  const starts = await waitFor(async () => {
    const list = (await readEvents(markerDir)).filter((e) => e.event === "start");
    return list.length >= 2 ? list : null;
  }, "server restart");
  assert.deepEqual(
    starts.map((e) => e.ppid),
    [supervisor.pid, supervisor.pid],
  );
  assert.match(output, /Updated runtime entry not found/);
  const exited = once(supervisor, "exit");
  supervisor.kill("SIGTERM");
  assert.deepEqual(await exited, [0, null]);
});
