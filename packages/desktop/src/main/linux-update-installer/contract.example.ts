/**
 * desktop-linux-update-installer 标准调用示例：Linux 打包态在退出准备前完成安装与校验，
 * 成功后才清理服务并以 detached 进程重启新版本。
 */
import type { DesktopLinuxUpdateInstallerContract } from "./contract.js";

export async function exampleDesktopLinuxUpdateInstaller(
  contract: DesktopLinuxUpdateInstallerContract,
  input: { resourcesPath: string; installerPath: string; version: string },
): Promise<boolean> {
  const kind = await contract.detectLinuxUpdatePackageKind({
    resourcesPath: input.resourcesPath,
    installerPath: input.installerPath,
    appImagePath: process.env.APPIMAGE,
  });
  if (!kind) return false;
  const result = await contract.installLinuxUpdate({
    kind,
    installerPath: input.installerPath,
    version: input.version,
    executablePath: process.execPath,
    appImagePath: process.env.APPIMAGE,
  });
  if (!result.ok) return false;
  contract.spawnLinuxRelaunch(
    contract.buildLinuxRelaunchCommand({
      pid: process.pid,
      executablePath: result.relaunchPath,
      argv: process.argv.slice(1),
      env: process.env,
    }),
  );
  return true;
}
