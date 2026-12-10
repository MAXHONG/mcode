export {
  buildLinuxManualInstallCommand,
  classifyPrivilegedInstallFailure,
  detectLinuxUpdatePackageKind,
  hasNoNewPrivs,
  installLinuxUpdate,
  normalizeLinuxPackageVersion,
  resolveAppImageDestination,
} from "./linuxUpdateInstaller.js";
export {
  buildLinuxRelaunchCommand,
  filterLinuxRelaunchArgs,
  relaunchAppPreservingPrivileges,
  relaunchLinuxApp,
  sanitizeLinuxRelaunchEnv,
  spawnLinuxRelaunch,
  wrapLinuxRelaunchWithSystemdRun,
} from "./linuxRelaunch.js";
export type { RelaunchLinuxAppOptions } from "./linuxRelaunch.js";
export type {
  LinuxCommandResult,
  LinuxRelaunchCommand,
  LinuxUpdateInstallResult,
  LinuxUpdateInstallTarget,
  LinuxUpdateInstallerDeps,
  LinuxUpdatePackageKind,
} from "./contract.js";
