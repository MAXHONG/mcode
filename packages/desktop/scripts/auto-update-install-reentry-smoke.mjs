import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { build } from "esbuild";
import { _electron } from "playwright-core";

const preparingDownloadFailure = process.argv.includes("--preparing-download-failure");
const pendingCheck = process.argv.includes("--pending-check");
const nativeInstallError = process.argv.includes("--native-install-error");
const ordinaryQuit = process.argv.includes("--ordinary-quit");
const linuxDeb = process.argv.includes("--linux-deb");
const menuInstall = process.argv.includes("--menu-install");
const sudoProbeAuthorized = process.argv.includes("--sudo-probe-authorized");
const postponeLinuxAuthorization = process.argv.includes("--postpone-linux-authorization");

// 真实 Electron 退出时序回归：替换安装器 IO，不接触用户应用、更新缓存或 ShipIt。
if (process.platform !== "darwin") {
  console.log("auto-update install reentry smoke: macOS only (skipped)");
  process.exit(0);
}

const desktopDir = resolve(import.meta.dirname, "..");
const repoRoot = resolve(desktopDir, "../..");
const require = createRequire(resolve(desktopDir, "package.json"));
await mkdir(resolve(desktopDir, ".e2e-artifacts"), { recursive: true });
const artifactDir = await mkdtemp(resolve(desktopDir, ".e2e-artifacts/update-install-reentry-"));
await mkdir(resolve(artifactDir, "user-data"));
const entryPath = resolve(artifactDir, "main.cjs");

await build({
  stdin: {
    resolveDir: desktopDir,
    sourcefile: "auto-update-install-reentry-fixture.mjs",
    contents: `
      import { app, BrowserWindow, dialog, ipcMain } from "electron";
      import { PlatformChannels } from "@mcode/shared";
      import { initAutoUpdater, downloadAvailableUpdate, getAutoUpdaterState, requestAutoUpdateCheckWithoutWindow } from "./src/main/autoUpdater.ts";

      (async () => {
      const autoUpdater = globalThis.__smokeUpdater;
      const nativeUpdater = autoUpdater.nativeUpdater;
      const order = [];
      let installCalls = 0;
      let prepareCalls = 0;
      let nativeInstallCalls = 0;
      let relaunchCalls = 0;
      const preparingDownloadFailure = ${JSON.stringify(preparingDownloadFailure)};
      const pendingCheck = ${JSON.stringify(pendingCheck)};
      const nativeInstallError = ${JSON.stringify(nativeInstallError)};
      const ordinaryQuit = ${JSON.stringify(ordinaryQuit)};
      const linuxDeb = ${JSON.stringify(linuxDeb)};
      const menuInstall = ${JSON.stringify(menuInstall)};
      const sudoProbeAuthorized = ${JSON.stringify(sudoProbeAuthorized)};
      const postponeLinuxAuthorization = ${JSON.stringify(postponeLinuxAuthorization)};
      let authorizationPrompts = 0;
      if (linuxDeb) {
        Object.defineProperty(process, "getuid", { value: () => 1000, configurable: true });
        dialog.showMessageBox = async () => {
          authorizationPrompts++;
          order.push("authorization-prompt");
          return { response: postponeLinuxAuthorization && authorizationPrompts === 1 ? 1 : 0 };
        };
      }
      let finishPreparation;
      const preparation = new Promise((resolve) => { finishPreparation = resolve; });

      app.setPath("userData", ${JSON.stringify(resolve(artifactDir, "user-data"))});
      Object.defineProperty(app, "isPackaged", { value: true });
      autoUpdater.checkForUpdates = () => pendingCheck ? new Promise(() => {}) : Promise.resolve(null);
      app.relaunch = () => { relaunchCalls++; order.push("relaunch"); };
      // Linux 先安装校验再退出（docs/desktop/linux-update-install-first.md）：替换安装器边界，
      // 首次安装可模拟授权取消，第二次点击重试成功；成功后由 relaunchCurrentApp 直接 app.exit(0)。
      let linuxInstallAttempts = 0;
      globalThis.__smokeLinuxInstall = async (target) => {
        linuxInstallAttempts++;
        order.push("linux-install");
        if (target.kind !== "deb" || target.installerPath !== "/tmp/mcode smoke/update.deb" || target.version !== "99.0.0") {
          throw new Error("unexpected Linux install target " + JSON.stringify(target));
        }
        if (nativeInstallError && linuxInstallAttempts === 1) {
          return { ok: false, reason: "cancelled", detail: "smoke cancelled", manualCommand: "sudo apt install '/tmp/mcode smoke/update.deb'" };
        }
        nativeInstallCalls++;
        return { ok: true, relaunchPath: "/opt/Mcode/mcode", installedVersion: "99.0.0" };
      };
      globalThis.__smokeLinuxRelaunch = () => { relaunchCalls++; order.push("relaunch"); };
      const originalExit = app.exit.bind(app);
      app.exit = (code) => {
        if (linuxDeb) {
          // Linux 新流程不经过 electron-updater 的 quitAndInstall，也不会触发 before-quit。
          order.push("exit");
          console.log("UPDATE_INSTALL_RESULT=" + JSON.stringify({ installCalls, prepareCalls, nativeInstallCalls, relaunchCalls, prevented: false, order }));
        } else if (nativeInstallError) {
          order.push("recovery-exit");
          console.log("UPDATE_INSTALL_RESULT=" + JSON.stringify({ installCalls, prepareCalls, nativeInstallCalls, relaunchCalls, prevented: false, order }));
        }
        originalExit(code);
      };
      autoUpdater.squirrelDownloadedUpdate = false;
      const originalInstall = autoUpdater.quitAndInstall.bind(autoUpdater);
      autoUpdater.quitAndInstall = () => {
        installCalls++;
        order.push("install-entry");
        originalInstall();
      };
      if (linuxDeb) {
        autoUpdater.downloadedUpdateHelper = {
          file: "/tmp/mcode smoke/update.deb", downloadedFileInfo: { isAdminRightsRequired: false },
        };
        // 旧流程在退出阶段由 DebUpdater 同步执行 pkexec；新流程不允许再走这条路径。
        autoUpdater.hasCommand = (command) => ["dpkg", "pkexec"].includes(command);
        autoUpdater.spawnSyncLog = (command) => {
          order.push("command:" + command);
          throw new Error("Linux install must not run inside electron-updater quitAndInstall");
        };
      } else {
        nativeUpdater.checkForUpdates = () => {
          // 根因发生在原生 staging 回调晚于安装入口返回时，不用超时猜测状态。
          setImmediate(() => {
            if (nativeInstallError) {
              order.push("native-error");
              nativeUpdater.emit("error", new Error("native staging failed"));
            } else {
              order.push("native-staged");
              nativeUpdater.emit("update-downloaded");
            }
          });
        };
        nativeUpdater.quitAndInstall = () => {
          if (nativeInstallCalls > 0) return;
          nativeInstallCalls++;
          order.push("native-install");
          setImmediate(() => app.quit());
        };
      }

      await app.whenReady();
      await initAutoUpdater({
        onBeforeQuitAndInstall: async () => {
          prepareCalls++;
          order.push("prepare");
          if (preparingDownloadFailure) await preparation;
        },
      });
      ipcMain.handle("smoke-background-download-failure", () => {
        autoUpdater.downloadUpdate = async () => { throw new Error("background download must not start"); };
        autoUpdater.emit("update-available", { version: "99.0.1" });
        autoUpdater.emit("update-downloaded", { version: "99.0.1" });
        downloadAvailableUpdate("smoke-background");
        order.push("background-target-locked");
      });
      ipcMain.handle("smoke-finish-preparation", () => { finishPreparation(); });
      ipcMain.handle("smoke-authorization-prompts", () => authorizationPrompts);
      ipcMain.handle("smoke-install-observation", () => ({
        state: getAutoUpdaterState(),
        prepareCalls,
        nativeInstallCalls,
        order: [...order],
      }));
      const triggerInstallMethod = menuInstall ? "send" : "invoke";
      const triggerInstallChannel = menuInstall
        ? "smoke-menu-install"
        : ordinaryQuit
          ? "smoke-ordinary-quit"
          : PlatformChannels.QuitAndInstallUpdate;
      const win = new BrowserWindow({
        width: 420, height: 200,
        webPreferences: { nodeIntegration: true, contextIsolation: false },
      });
      await win.loadURL("data:text/html," + encodeURIComponent(
        '<button id="install">Restart to update</button><script>' +
        'document.getElementById("install").onclick = () => ' +
        // 修复原因：方法名未加引号会拼成 ipcRenderer[invoke]，renderer 点击即抛 "invoke is not defined"，
        // 安装请求从未到达 main，所有场景只能超时（v4.2.1 排查时确认 main 上原版同样失败）。
        'require("electron").ipcRenderer[' + JSON.stringify(triggerInstallMethod) + '](' + JSON.stringify(triggerInstallChannel) + ');' +
        '</script>'
      ));
      ipcMain.handle("smoke-ordinary-quit", () => { app.quit(); });
      ipcMain.on("smoke-menu-install", () => { requestAutoUpdateCheckWithoutWindow("smoke-menu"); });
      autoUpdater.emit("update-downloaded", { version: "99.0.0" });
      app.on("before-quit", (event) => {
        order.push("before-quit");
        console.log("UPDATE_INSTALL_RESULT=" + JSON.stringify({
          installCalls, prepareCalls, nativeInstallCalls, relaunchCalls,
          prevented: event.defaultPrevented, order,
        }));
        // 旧实现会拦截退出并重入；立即结束隔离夹具，避免无限循环。
        if (event.defaultPrevented) app.exit(2);
      });
      })().catch((error) => { console.error(error); app.exit(1); });
    `,
  },
  outfile: entryPath,
  bundle: true,
  platform: "node",
  format: "cjs",
  // 在 macOS 的真实 Electron 中执行 DebUpdater；只替换平台判断和系统命令边界。
  // 这验证 Linux 安装器调用顺序，不代表 Linux 实机文件替换验收。
  ...(linuxDeb ? { define: { "process.platform": '"linux"' } } : {}),
  banner: {
    js: `globalThis.__smokeUpdater = ${linuxDeb ? 'new (require("electron-updater").DebUpdater)()' : 'require("electron-updater").autoUpdater'};`,
  },
  external: ["electron", "electron-updater", "semver"],
  alias: { "@mcode/shared": resolve(repoRoot, "packages/shared/src/index.ts") },
  plugins: [
    {
      name: "isolated-sudo-probe",
      setup(buildApi) {
        buildApi.onResolve({ filter: /^node:child_process$/ }, (args) => {
          if (args.importer.endsWith("/src/main/autoUpdater.ts")) {
            return { path: "sudo-probe", namespace: "sudo-probe" };
          }
        });
        buildApi.onLoad({ filter: /.*/, namespace: "sudo-probe" }, () => ({
          contents: `
            export function execFile(_file, _args, _options, callback) {
              if (${JSON.stringify(sudoProbeAuthorized)}) {
                callback(null, "", "");
                return;
              }
              const error = Object.assign(new Error("sudo probe denied"), { code: 1 });
              callback(error, "", "");
            }
          `,
          loader: "js",
        }));
      },
    },
    {
      name: "isolated-smoke-updater",
      setup(buildApi) {
        buildApi.onResolve({ filter: /^electron-updater$/ }, (args) => {
          if (args.importer.endsWith("/src/main/autoUpdater.ts")) {
            return { path: "updater", namespace: "smoke-updater" };
          }
        });
        buildApi.onLoad({ filter: /.*/, namespace: "smoke-updater" }, () => ({
          contents:
            'export { CancellationToken } from "electron-updater"; export default { autoUpdater: globalThis.__smokeUpdater };',
          resolveDir: desktopDir,
        }));
      },
    },
    {
      // 安装器命令构造、失败映射与重启参数由 linuxUpdateInstaller.test.ts 覆盖；
      // 这里在真实 Electron 退出时序中只验证 main 的「先安装、后准备、再重启」顺序。
      name: "isolated-linux-update-installer",
      setup(buildApi) {
        buildApi.onResolve({ filter: /^\.\/linux-update-installer\/index\.js$/ }, (args) => {
          if (linuxDeb && args.importer.endsWith("/src/main/autoUpdater.ts")) {
            return { path: "linux-installer", namespace: "smoke-linux-installer" };
          }
        });
        buildApi.onLoad({ filter: /.*/, namespace: "smoke-linux-installer" }, () => ({
          contents: `
            export async function detectLinuxUpdatePackageKind() { return "deb"; }
            export async function installLinuxUpdate(target) { return globalThis.__smokeLinuxInstall(target); }
            export function relaunchAppPreservingPrivileges(_app, options) { globalThis.__smokeLinuxRelaunch(options); }
          `,
          loader: "js",
        }));
      },
    },
    {
      name: "isolated-smoke-logger",
      setup(buildApi) {
        buildApi.onResolve({ filter: /^\.\/logger\.js$/ }, (args) => {
          if (args.importer.endsWith("/src/main/autoUpdater.ts")) {
            return { path: "logger", namespace: "smoke" };
          }
        });
        buildApi.onLoad({ filter: /.*/, namespace: "smoke" }, () => ({
          contents:
            "export const logger = { info: console.log, warn: console.warn, error: console.error };",
        }));
      },
    },
  ],
});

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
let electronApp;
let output = "";
try {
  electronApp = await _electron.launch({
    executablePath: require("electron"),
    args: [entryPath],
    env,
  });
  const child = electronApp.process();
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on("data", (chunk) => {
      output += chunk.toString();
    });
  }
  const exited = new Promise((resolveExit, rejectExit) => {
    child.once("exit", (code, signal) => resolveExit({ code, signal }));
    child.once("error", rejectExit);
  });
  const page = await electronApp.firstWindow();
  if (linuxDeb && postponeLinuxAuthorization && !sudoProbeAuthorized) {
    await page.locator("#install").click();
    const authorizationDeadline = Date.now() + 3_000;
    let authorizationPromptCount = 0;
    while (authorizationPromptCount < 1 && Date.now() < authorizationDeadline) {
      authorizationPromptCount = await page.evaluate(() =>
        require("electron").ipcRenderer.invoke("smoke-authorization-prompts"),
      );
      if (authorizationPromptCount < 1) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    assert.equal(authorizationPromptCount, 1, output);
    const postponed = await page.evaluate(() =>
      require("electron").ipcRenderer.invoke("smoke-install-observation"),
    );
    assert.equal(postponed.state.kind, "update-downloaded", output);
    assert.equal(postponed.prepareCalls, 0, output);
    assert.equal(postponed.nativeInstallCalls, 0, output);
    assert.deepEqual(postponed.order, ["authorization-prompt"], output);
    assert.equal(
      await page.evaluate(() =>
        require("electron").ipcRenderer.invoke("smoke-authorization-prompts"),
      ),
      1,
      output,
    );
    await page.locator("#install").click();
  } else {
    await page.locator("#install").click();
  }
  if (linuxDeb && nativeInstallError) {
    // 授权取消：应用必须保持运行、不执行退出准备，ready 包保留并展示原因与手动命令。
    const failureDeadline = Date.now() + 5_000;
    let failed;
    while (Date.now() < failureDeadline) {
      failed = await page.evaluate(() =>
        require("electron").ipcRenderer.invoke("smoke-install-observation"),
      );
      if (failed.state.installVerification?.kind === "install-failed") break;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.equal(failed?.state.kind, "update-downloaded", output);
    assert.deepEqual(
      failed.state.installVerification,
      {
        kind: "install-failed",
        reason: "cancelled",
        manualCommand: "sudo apt install '/tmp/mcode smoke/update.deb'",
      },
      output,
    );
    assert.equal(failed.prepareCalls, 0, output);
    assert.equal(failed.nativeInstallCalls, 0, output);
    // 用户直接在同一窗口重试，第二次安装成功后才退出重启。
    await page.locator("#install").click();
  }
  if (preparingDownloadFailure) {
    await page.evaluate(() =>
      require("electron").ipcRenderer.invoke("smoke-background-download-failure"),
    );
    await page.locator("#install").click();
    await page.evaluate(() => require("electron").ipcRenderer.invoke("smoke-finish-preparation"));
  }
  const expectedAuthorizationPromptCount =
    linuxDeb && !sudoProbeAuthorized ? (postponeLinuxAuthorization ? 2 : 1) : 0;
  const expectedAuthorizationOrder = Array.from(
    { length: expectedAuthorizationPromptCount },
    () => "authorization-prompt",
  );
  const linuxRetryAuthorizationOrder =
    linuxDeb && !sudoProbeAuthorized ? ["authorization-prompt"] : [];
  const timeout = AbortSignal.timeout(15_000);
  const result = await Promise.race([
    exited,
    new Promise((_, reject) =>
      timeout.addEventListener(
        "abort",
        () => reject(new Error("Electron did not exit after install")),
        { once: true },
      ),
    ),
  ]);
  assert.equal(result.code, 0, output);
  const reportLine = output.split("\n").find((line) => line.startsWith("UPDATE_INSTALL_RESULT="));
  assert.ok(reportLine, output);
  const report = JSON.parse(reportLine.slice("UPDATE_INSTALL_RESULT=".length));
  const expectedReport =
    linuxDeb && !ordinaryQuit
      ? {
          // Linux 先安装校验：不调用 electron-updater quitAndInstall；安装成功后才 prepare，再直接重启退出。
          installCalls: 0,
          prepareCalls: 1,
          nativeInstallCalls: 1,
          relaunchCalls: 1,
          prevented: false,
          order: [
            ...expectedAuthorizationOrder,
            "linux-install",
            ...(nativeInstallError ? [...linuxRetryAuthorizationOrder, "linux-install"] : []),
            "prepare",
            "relaunch",
            "exit",
          ],
        }
      : {
          installCalls: ordinaryQuit ? 0 : 1,
          prepareCalls: ordinaryQuit ? 0 : 1,
          nativeInstallCalls: ordinaryQuit || nativeInstallError ? 0 : 1,
          relaunchCalls: ordinaryQuit ? 0 : nativeInstallError ? 1 : 0,
          prevented: false,
          order: ordinaryQuit
            ? ["before-quit"]
            : [
                "prepare",
                ...(preparingDownloadFailure ? ["background-target-locked"] : []),
                "install-entry",
                ...(nativeInstallError
                  ? ["native-error", "relaunch", "recovery-exit"]
                  : ["native-staged", "native-install", "before-quit"]),
              ],
        };
  assert.deepEqual(report, expectedReport);
  await writeFile(
    resolve(artifactDir, "result.json"),
    JSON.stringify({ ...result, ...report }, null, 2),
  );
  console.log("auto-update install reentry smoke: PASS", artifactDir);
} finally {
  await writeFile(resolve(artifactDir, "electron.log"), output);
  await electronApp?.close().catch(() => {});
}
