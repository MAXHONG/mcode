import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
  chmod as chmodFs,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildLinuxManualInstallCommand,
  buildLinuxRelaunchCommand,
  classifyPrivilegedInstallFailure,
  detectLinuxUpdatePackageKind,
  filterLinuxRelaunchArgs,
  hasNoNewPrivs,
  installLinuxUpdate,
  resolveAppImageDestination,
  sanitizeLinuxRelaunchEnv,
  spawnLinuxRelaunch,
  wrapLinuxRelaunchWithSystemdRun,
  type LinuxCommandResult,
  type LinuxUpdateInstallerDeps,
} from "../src/main/linux-update-installer/index.js";

// spec：docs/desktop/linux-update-install-first.md
// 根因（2026-12-10 Docker 实测）：deb 授权失败静默重启回旧版、app.relaunch() 继承 NoNewPrivs、
// DebUpdater 的 apt-get -f 兜底误判成功。这里锁定新安装器的命令构造、失败原因与版本校验。

const ok = (stdout = ""): LinuxCommandResult => ({ code: 0, stdout, stderr: "" });
const fail = (code: number | null, stderr = "", extra: Partial<LinuxCommandResult> = {}) => ({
  code,
  stdout: "",
  stderr,
  ...extra,
});

let workDir: string;
let originalGetuid: typeof process.getuid;

beforeEach(async () => {
  workDir = await mkdtemp(join(tmpdir(), "mcode-linux-update-"));
  originalGetuid = process.getuid;
  Object.defineProperty(process, "getuid", { value: () => 1000, configurable: true });
});

afterEach(async () => {
  Object.defineProperty(process, "getuid", { value: originalGetuid, configurable: true });
  await rm(workDir, { recursive: true, force: true });
});

function createDeps(
  handler: (file: string, args: readonly string[]) => LinuxCommandResult,
  overrides: Partial<LinuxUpdateInstallerDeps> = {},
) {
  const calls: Array<{ file: string; args: readonly string[] }> = [];
  const deps: Partial<LinuxUpdateInstallerDeps> = {
    runCommand: vi.fn(async (file: string, args: readonly string[]) => {
      calls.push({ file, args });
      return handler(file, args);
    }),
    readProcessStatus: vi.fn(async () => "Name:\tmcode\nNoNewPrivs:\t0\n"),
    findExecutable: vi.fn(async (name: string) => `/usr/bin/${name}`),
    logger: { info: vi.fn(), warn: vi.fn() },
    ...overrides,
  };
  return { deps, calls };
}

async function createInstaller(name: string): Promise<string> {
  const path = join(workDir, name);
  await writeFile(path, "package-bytes");
  return path;
}

describe("detectLinuxUpdatePackageKind", () => {
  it("按 resources/package-type 识别系统包，并要求下载文件扩展名一致", async () => {
    await writeFile(join(workDir, "package-type"), "deb\n");
    await expect(
      detectLinuxUpdatePackageKind({ resourcesPath: workDir, installerPath: "/c/Mcode-4.2.1.deb" }),
    ).resolves.toBe("deb");
    // 禁止跨格式安装：deb 安装形态拿到 AppImage 文件时拒绝。
    await expect(
      detectLinuxUpdatePackageKind({
        resourcesPath: workDir,
        installerPath: "/c/Mcode-4.2.1.AppImage",
      }),
    ).resolves.toBeNull();
  });

  it("没有 package-type 且运行在 AppImage 中时识别为 appimage", async () => {
    await expect(
      detectLinuxUpdatePackageKind({
        resourcesPath: workDir,
        installerPath: "/c/Mcode-4.2.1-linux-x86_64.AppImage",
        appImagePath: "/home/u/Mcode.AppImage",
      }),
    ).resolves.toBe("appimage");
    await expect(
      detectLinuxUpdatePackageKind({ resourcesPath: workDir, installerPath: "/c/x.AppImage" }),
    ).resolves.toBeNull();
  });
});

describe("classifyPrivilegedInstallFailure", () => {
  it("映射 pkexec 退出码与输出到用户可执行的原因", () => {
    expect(classifyPrivilegedInstallFailure(fail(126))).toBe("cancelled");
    expect(
      classifyPrivilegedInstallFailure(
        fail(127, "Error executing command as another user: Not authorized"),
      ),
    ).toBe("not-authorized");
    expect(classifyPrivilegedInstallFailure(fail(127, "pkexec must be setuid root"))).toBe(
      "restart-required",
    );
    expect(
      classifyPrivilegedInstallFailure(fail(127, "Error: No authentication agent found.")),
    ).toBe("no-agent");
    expect(classifyPrivilegedInstallFailure(fail(null, "", { errorCode: "ENOENT" }))).toBe(
      "no-agent",
    );
    expect(classifyPrivilegedInstallFailure(fail(100, "E: Could not get lock"))).toBe(
      "package-manager",
    );
  });

  it("识别 /proc/self/status 中的 NoNewPrivs", () => {
    expect(hasNoNewPrivs("Name:\tmcode\nNoNewPrivs:\t1\nSeccomp:\t0\n")).toBe(true);
    expect(hasNoNewPrivs("NoNewPrivs:\t0\n")).toBe(false);
    expect(hasNoNewPrivs(null)).toBe(false);
  });
});

describe("installLinuxUpdate（系统包）", () => {
  it("deb：pkexec 一次执行固定脚本，安装包路径只作为位置参数，按已安装版本裁决成功", async () => {
    const installerPath = await createInstaller("Mcode 4.2.1 $(rm -rf ~).deb");
    let installed = "4.2.0";
    const { deps, calls } = createDeps((file, args) => {
      if (file.endsWith("dpkg-deb")) return ok("Package: mcode\nVersion: 4.2.1\n");
      if (file.endsWith("dpkg-query")) return ok(`install ok installed\t${installed}\n`);
      if (file.endsWith("pkexec")) {
        installed = "4.2.1";
        return ok();
      }
      throw new Error(`unexpected ${file} ${args.join(" ")}`);
    });

    const result = await installLinuxUpdate(
      { kind: "deb", installerPath, version: "4.2.1", executablePath: "/opt/Mcode/mcode" },
      deps,
    );

    expect(result).toEqual({
      ok: true,
      relaunchPath: "/opt/Mcode/mcode",
      installedVersion: "4.2.1",
    });
    const pkexecCall = calls.find((call) => call.file.endsWith("pkexec"));
    expect(pkexecCall?.args.slice(0, 3)).toEqual(["--disable-internal-agent", "/bin/sh", "-c"]);
    const script = pkexecCall!.args[3]!;
    // 路径不拼进脚本文本，避免 shell 注入；不做 apt-get -f 兜底。
    expect(script).not.toContain(installerPath);
    expect(script).not.toContain("install -f");
    expect(script).toContain(
      'apt-get install -y --allow-downgrades -o DPkg::Lock::Timeout=120 "$1"',
    );
    expect(pkexecCall!.args.slice(4)).toEqual(["mcode-update", installerPath]);
  });

  it("deb：用户取消授权时返回 cancelled 与手动命令，不报告成功", async () => {
    const installerPath = await createInstaller("Mcode-4.2.1-linux-amd64.deb");
    const { deps } = createDeps((file) => {
      if (file.endsWith("dpkg-deb")) return ok("Package: mcode\nVersion: 4.2.1\n");
      if (file.endsWith("dpkg-query")) return ok("install ok installed\t4.2.0\n");
      if (file.endsWith("pkexec")) return fail(126);
      throw new Error(file);
    });

    const result = await installLinuxUpdate(
      { kind: "deb", installerPath, version: "4.2.1", executablePath: "/opt/Mcode/mcode" },
      deps,
    );

    expect(result).toMatchObject({
      ok: false,
      reason: "cancelled",
      manualCommand: `sudo apt install '${installerPath}'`,
    });
  });

  it("deb：命令成功但已安装版本未变时判定 verification 失败（防 apt-get -f 式误判）", async () => {
    const installerPath = await createInstaller("Mcode-4.2.1-linux-amd64.deb");
    const { deps } = createDeps((file) => {
      if (file.endsWith("dpkg-deb")) return ok("Package: mcode\nVersion: 4.2.1\n");
      if (file.endsWith("dpkg-query")) return ok("install ok installed\t4.2.0\n");
      if (file.endsWith("pkexec")) return ok();
      throw new Error(file);
    });

    const result = await installLinuxUpdate(
      { kind: "deb", installerPath, version: "4.2.1", executablePath: "/opt/Mcode/mcode" },
      deps,
    );

    expect(result).toMatchObject({ ok: false, reason: "verification" });
  });

  it("deb：解包一半（half-configured）不算安装成功", async () => {
    const installerPath = await createInstaller("Mcode-4.2.1-linux-amd64.deb");
    let status = "install ok installed\t4.2.0";
    const { deps } = createDeps((file) => {
      if (file.endsWith("dpkg-deb")) return ok("Package: mcode\nVersion: 4.2.1\n");
      if (file.endsWith("dpkg-query")) return ok(`${status}\n`);
      if (file.endsWith("pkexec")) {
        status = "install ok half-configured\t4.2.1";
        return ok();
      }
      throw new Error(file);
    });

    const result = await installLinuxUpdate(
      { kind: "deb", installerPath, version: "4.2.1", executablePath: "/opt/Mcode/mcode" },
      deps,
    );

    expect(result).toMatchObject({ ok: false, reason: "verification" });
  });

  it("当前进程 NoNewPrivs=1 时不执行 pkexec，直接返回 restart-required", async () => {
    const installerPath = await createInstaller("Mcode-4.2.1-linux-amd64.deb");
    const { deps, calls } = createDeps(
      (file) => {
        if (file.endsWith("dpkg-deb")) return ok("Package: mcode\nVersion: 4.2.1\n");
        if (file.endsWith("dpkg-query")) return ok("install ok installed\t4.2.0\n");
        throw new Error(`should not run ${file}`);
      },
      { readProcessStatus: vi.fn(async () => "NoNewPrivs:\t1\n") },
    );

    const result = await installLinuxUpdate(
      { kind: "deb", installerPath, version: "4.2.1", executablePath: "/opt/Mcode/mcode" },
      deps,
    );

    expect(result).toMatchObject({ ok: false, reason: "restart-required" });
    expect(calls.some((call) => call.file.endsWith("pkexec"))).toBe(false);
  });

  it("目标版本已安装（上次安装成功但重启被推迟）时跳过包管理器", async () => {
    const installerPath = await createInstaller("Mcode-4.2.1-linux-amd64.deb");
    const { deps, calls } = createDeps((file) => {
      if (file.endsWith("dpkg-deb")) return ok("Package: mcode\nVersion: 4.2.1\n");
      if (file.endsWith("dpkg-query")) return ok("install ok installed\t4.2.1\n");
      throw new Error(`should not run ${file}`);
    });

    const result = await installLinuxUpdate(
      { kind: "deb", installerPath, version: "4.2.1", executablePath: "/opt/Mcode/mcode" },
      deps,
    );

    expect(result).toMatchObject({ ok: true });
    expect(calls.some((call) => call.file.endsWith("pkexec"))).toBe(false);
  });

  it("没有 pkexec 时返回 no-agent", async () => {
    const installerPath = await createInstaller("Mcode-4.2.1-linux-x86_64.rpm");
    const { deps } = createDeps(
      (file) => {
        if (file.endsWith("/rpm")) return ok("");
        throw new Error(file);
      },
      {
        findExecutable: vi.fn(async (name: string) =>
          name === "pkexec" ? null : `/usr/bin/${name}`,
        ),
      },
    );

    const result = await installLinuxUpdate(
      { kind: "rpm", installerPath, version: "4.2.1", executablePath: "/opt/Mcode/mcode" },
      deps,
    );

    expect(result).toMatchObject({
      ok: false,
      reason: "no-agent",
      manualCommand: `sudo dnf install '${installerPath}'`,
    });
  });

  it("拒绝非绝对路径或含换行的安装包路径", async () => {
    const { deps, calls } = createDeps(() => ok());
    await expect(
      installLinuxUpdate(
        { kind: "deb", installerPath: "relative.deb", version: "4.2.1", executablePath: "/x" },
        deps,
      ),
    ).resolves.toMatchObject({ ok: false, reason: "unknown" });
    expect(calls).toHaveLength(0);
  });
});

describe("installLinuxUpdate（AppImage）", () => {
  it("文件名含版本号时写入新版本文件名并删除旧文件，新文件可执行", async () => {
    const oldPath = join(workDir, "Mcode-4.2.0-linux-x86_64.AppImage");
    await writeFile(oldPath, "old");
    await chmodFs(oldPath, 0o755);
    const installerPath = join(workDir, "cache-Mcode-4.2.1-linux-x86_64.AppImage");
    await writeFile(installerPath, "new");
    const { deps } = createDeps(() => ok());

    const result = await installLinuxUpdate(
      {
        kind: "appimage",
        installerPath,
        version: "4.2.1",
        executablePath: "/tmp/.mount_x/mcode",
        appImagePath: oldPath,
      },
      deps,
    );

    const destination = join(workDir, "cache-Mcode-4.2.1-linux-x86_64.AppImage");
    expect(result).toEqual({ ok: true, relaunchPath: destination });
    await expect(stat(oldPath)).rejects.toThrow();
    expect(await readFile(destination, "utf8")).toBe("new");
    expect((await stat(destination)).mode & 0o111).not.toBe(0);
    expect((await readdir(workDir)).some((name) => name.includes(".mcode-update-"))).toBe(false);
  });

  it("自定义固定文件名（不含版本号）时原地覆盖", () => {
    expect(
      resolveAppImageDestination("/home/u/Apps/Mcode.AppImage", "/c/Mcode-4.2.1.AppImage"),
    ).toBe("/home/u/Apps/Mcode.AppImage");
    expect(
      resolveAppImageDestination(
        "/home/u/Mcode-4.2.0-linux-x86_64.AppImage",
        "/c/Mcode-4.2.1-linux-x86_64.AppImage",
      ),
    ).toBe("/home/u/Mcode-4.2.1-linux-x86_64.AppImage");
  });

  it("目录不可写时返回 appimage-not-writable，旧文件保持不变", async () => {
    if (process.getuid && originalGetuid?.() === 0) return; // root 下权限位不生效
    const appDir = join(workDir, "ro");
    await (await import("node:fs/promises")).mkdir(appDir);
    const oldPath = join(appDir, "Mcode.AppImage");
    await writeFile(oldPath, "old");
    await chmodFs(appDir, 0o555);
    const installerPath = join(workDir, "Mcode-4.2.1.AppImage");
    await writeFile(installerPath, "new");
    const { deps } = createDeps(() => ok());
    try {
      const result = await installLinuxUpdate(
        {
          kind: "appimage",
          installerPath,
          version: "4.2.1",
          executablePath: "/x",
          appImagePath: oldPath,
        },
        deps,
      );
      expect(result).toMatchObject({ ok: false, reason: "appimage-not-writable" });
      expect(await readFile(oldPath, "utf8")).toBe("old");
    } finally {
      await chmodFs(appDir, 0o755);
    }
  });
});

describe("Linux 重启命令", () => {
  it("等待旧 PID 退出后 exec 新版本，只透传启动开关", () => {
    const command = buildLinuxRelaunchCommand({
      pid: 4321,
      executablePath: "/opt/Mcode/mcode",
      argv: [
        "--no-sandbox",
        "zcode://oauth?code=secret",
        "--remote-debugging-port=9222",
        "--ozone-platform=wayland",
      ],
      env: { PATH: "/usr/bin", HOME: "/home/u" },
    });
    expect(command.file).toBe("/bin/sh");
    expect(command.args[0]).toBe("-c");
    expect(command.args[1]).toContain('kill -0 "$pid"');
    expect(command.args[1]).toContain('exec "$@"');
    expect(command.args.slice(2)).toEqual([
      "mcode-relaunch",
      "4321",
      "/opt/Mcode/mcode",
      "--no-sandbox",
      "--ozone-platform=wayland",
    ]);
    expect(filterLinuxRelaunchArgs(["--disable-gpu", "--disable-gpu", "/some/file"])).toEqual([
      "--disable-gpu",
    ]);
  });

  it("剥离旧 AppImage 挂载点的运行时环境变量", () => {
    const env = sanitizeLinuxRelaunchEnv({
      APPDIR: "/tmp/.mount_abc",
      APPIMAGE: "/home/u/Mcode-4.2.0.AppImage",
      ARGV0: "x",
      OWD: "/home/u",
      PATH: "/tmp/.mount_abc:/tmp/.mount_abc/usr/sbin:/usr/bin",
      LD_LIBRARY_PATH: "/tmp/.mount_abc/usr/lib",
      ORIGINAL_XDG_CURRENT_DESKTOP: "ubuntu:GNOME",
      XDG_CURRENT_DESKTOP: "Unity",
      ELECTRON_RUN_AS_NODE: "1",
    });
    expect(env).toMatchObject({ PATH: "/usr/bin", XDG_CURRENT_DESKTOP: "ubuntu:GNOME" });
    for (const key of [
      "APPDIR",
      "APPIMAGE",
      "ARGV0",
      "OWD",
      "LD_LIBRARY_PATH",
      "ELECTRON_RUN_AS_NODE",
    ]) {
      expect(env).not.toHaveProperty(key);
    }
  });

  it("systemd-run 包装只传递图形会话与 MCODE_ 变量", () => {
    const wrapped = wrapLinuxRelaunchWithSystemdRun(
      buildLinuxRelaunchCommand({
        pid: 1,
        executablePath: "/opt/Mcode/mcode",
        argv: [],
        env: { DISPLAY: ":0", MCODE_DATA_BASE_DIR: "/d", SECRET_TOKEN: "x", PATH: "/usr/bin" },
      }),
      "/usr/bin/systemd-run",
    );
    expect(wrapped.file).toBe("/usr/bin/systemd-run");
    expect(wrapped.args).toContain("--user");
    expect(wrapped.args).toContain("--setenv=DISPLAY=:0");
    expect(wrapped.args).toContain("--setenv=MCODE_DATA_BASE_DIR=/d");
    expect(wrapped.args.join(" ")).not.toContain("SECRET_TOKEN");
    expect(wrapped.args.slice(wrapped.args.indexOf("--") + 1)[0]).toBe("/bin/sh");
  });

  it("detached 启动并 unref，吞掉异步 error", () => {
    const child = { unref: vi.fn(), on: vi.fn() };
    const spawnImpl = vi.fn(() => child);
    spawnLinuxRelaunch({ file: "/bin/sh", args: ["-c", "true"], env: {} }, spawnImpl);
    expect(spawnImpl).toHaveBeenCalledWith("/bin/sh", ["-c", "true"], {
      detached: true,
      stdio: "ignore",
      env: {},
    });
    expect(child.on).toHaveBeenCalledWith("error", expect.any(Function));
    expect(child.unref).toHaveBeenCalled();
  });

  it("手动安装命令对路径做 shell 单引号转义", () => {
    expect(buildLinuxManualInstallCommand("deb", "/c/it's.deb")).toBe(
      `sudo apt install '/c/it'\\''s.deb'`,
    );
    expect(buildLinuxManualInstallCommand("pacman", "/c/a.pkg.tar.zst")).toBe(
      "sudo pacman -U '/c/a.pkg.tar.zst'",
    );
  });
});
