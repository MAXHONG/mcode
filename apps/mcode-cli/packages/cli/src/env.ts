import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, parse, resolve } from "node:path";
import { config as loadDotenv } from "dotenv";
import {
  MCODE_RUNTIME_ENV_KEY,
  buildZCodeToolEnvPassthroughEnv,
  mintStandaloneMcodeCuaBrokerCredentials,
  normalizeMcodeRuntimeEnv,
  sanitizeZCodeRuntimeEnv,
  sanitizeMcodeRuntimeEnvInPlace,
  type McodeRuntimeEnv,
} from "@mcode/shared/runtime-env";

export type CliEnv = Record<string, string | undefined>;

export type DotenvLoadResult = {
  error?: Error;
  keys: string[];
  loaded: boolean;
  path?: string;
};

export type LoadCliDotenvOptions = {
  cwd?: string;
  env?: CliEnv;
};

export function prepareCliRuntimeEnv(
  env: CliEnv = process.env,
  argv: readonly string[] = process.argv,
): CliEnv {
  const prepared = {
    ...sanitizeZCodeRuntimeEnv(env),
    ...buildZCodeToolEnvPassthroughEnv(env),
  };
  applyCliRuntimeEnvDefaults(prepared, argv);
  return prepared;
}

export function applyCliRuntimeEnvSanitization(
  env: CliEnv,
  argv: readonly string[] = process.argv,
): void {
  const toolEnvPassthrough = buildZCodeToolEnvPassthroughEnv(env);
  sanitizeMcodeRuntimeEnvInPlace(env);
  Object.assign(env, toolEnvPassthrough);
  applyCliRuntimeEnvDefaults(env, argv);
}

// v4.2.1 起包含 linux：Linux 由原生 mcode-cua-daemon（AT-SPI2 / X11 / Wayland portal）执行，
// 旧集合缺 linux 导致终端里的 mcode 永远拿不到凭据组、node_repl 不创建 CUA runtime。
// 影响范围只有顶层交互/headless CLI；protocol server（桌面、SSH/WSL/Docker 远程）仍不自签。
export const STANDALONE_CUA_PLATFORMS: ReadonlySet<NodeJS.Platform> = new Set([
  "darwin",
  "win32",
  "linux",
]);

/** 规则见 docs/design/v2/cua-standalone-in-process-broker.md「形态判定」。 */
export function mintStandaloneCuaCredentialsIfEligible(input: {
  isProtocol: boolean;
  isPluginHost: boolean;
  platform: NodeJS.Platform;
}): boolean {
  if (input.isProtocol || input.isPluginHost) return false;
  if (!STANDALONE_CUA_PLATFORMS.has(input.platform)) return false;
  return mintStandaloneMcodeCuaBrokerCredentials();
}

export const findDotenv = (startDir: string): string | undefined => {
  let current = resolve(startDir);
  const root = parse(current).root;

  while (true) {
    const candidate = resolve(current, ".env");
    // 用户可能把 .env 当作目录使用（如 ~/.env/modelscope）。
    // existsSync 只检查存在性，不区分文件/目录；必须显式检查 isFile避免 loadDotenv 报错。
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }

    if (current === root) {
      return undefined;
    }

    const parent = dirname(current);
    if (parent === current) {
      return undefined;
    }
    current = parent;
  }
};

export const loadCliDotenv = (options: LoadCliDotenvOptions = {}): DotenvLoadResult => {
  const env = options.env ?? process.env;
  const dotenvPath = findDotenv(options.cwd ?? process.cwd());

  if (!dotenvPath) {
    return {
      keys: [],
      loaded: false,
    };
  }

  // The build used to inline .env values into dist. Loading at the CLI boundary
  // keeps secrets runtime-scoped and lets users rotate .env without rebuilding.
  const result = loadDotenv({
    override: false,
    path: dotenvPath,
    processEnv: env,
    quiet: true,
  });

  if (result.error) {
    return {
      error: result.error,
      keys: [],
      loaded: false,
      path: dotenvPath,
    };
  }

  return {
    keys: Object.keys(result.parsed ?? {}),
    loaded: true,
    path: dotenvPath,
  };
};

export function shouldLoadCliDotenvForProtocolServer(env: CliEnv): boolean {
  return resolveCliRuntimeEnv(env, process.argv) === "development";
}

function applyCliRuntimeEnvDefaults(env: CliEnv, argv: readonly string[]): void {
  env[MCODE_RUNTIME_ENV_KEY] = resolveCliRuntimeEnv(env, argv);
  applyBetaStorageDefault(env, argv);
}

function resolveCliRuntimeEnv(env: CliEnv, argv: readonly string[]): McodeRuntimeEnv {
  const explicit = normalizeMcodeRuntimeEnv(env[MCODE_RUNTIME_ENV_KEY]);
  if (explicit) {
    return explicit;
  }

  // CLI 运行时不再读取 NODE_ENV。源码 tsx 入口仍表示本地开发形态，
  // 但该判定来自入口路径，不来自用户 shell 里的 NODE_ENV。
  const entrypoint = (argv[1] ?? "").replace(/\\/g, "/");
  return entrypoint.endsWith(".ts") && entrypoint.includes("packages/cli/src")
    ? "development"
    : "production";
}

function applyBetaStorageDefault(env: CliEnv, argv: readonly string[]): void {
  if (env.MCODE_STORAGE_DIR?.trim()) return;
  const explicitBeta = env.MCODE_BETA === "1" || env.MCODE_ENV === "beta";
  const invokedAsBeta = argv.some((arg) => /(^|[/\\])mcode-beta(?:$|\.)/u.test(arg));
  if (!explicitBeta && !invokedAsBeta) return;
  env.MCODE_STORAGE_DIR = join(homedir(), ".mcode-beta");
}
