import { existsSync } from "node:fs";
import { win32 } from "node:path";

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";

export interface StdioCommand {
  args: string[];
  command: string;
}

/**
 * Windows 上兼容把整条命令写进 `command` 的 stdio 配置（如 `uvx mcp-server-time`）。
 *
 * cross-spawn 7.0.x 经 cmd.exe 启动时，空格后面的内容碰巧会成为参数，这类配置一直能用；
 * 7.1 起整串被当作一个程序名，启动报 ENOENT。只拆以裸命令名开头的写法：带路径的命令可能
 * 本身含空格（`C:\Program Files\…`），旧版本也不会拆。其他平台从未支持过这种写法。
 */
export function splitWindowsCommandLine(
  input: StdioCommand,
  options: {
    cwd?: string;
    env: Record<string, string>;
    fileExists?: (path: string) => boolean;
    platform?: NodeJS.Platform;
  },
): StdioCommand {
  if ((options.platform ?? process.platform) !== "win32") return input;
  const match = /^([^\s"\\/:]+)\s+(\S.*)$/s.exec(input.command.trim());
  if (!match || isCommandFile(input.command.trim(), options)) return input;

  const [, command, rest] = match;
  const inlineArgs = (rest!.match(/(?:[^\s"]|"[^"]*"?)+/g) ?? []).map((arg) =>
    arg.replaceAll('"', ""),
  );
  return { args: [...inlineArgs, ...input.args], command: command! };
}

/** 名字本身带空格的程序（`my server.exe`）按原样启动，不拆。 */
function isCommandFile(
  command: string,
  options: { cwd?: string; env: Record<string, string>; fileExists?: (path: string) => boolean },
): boolean {
  const fileExists = options.fileExists ?? existsSync;
  const directories = [
    options.cwd ?? process.cwd(),
    ...(options.env.PATH ?? process.env.PATH ?? "").split(win32.delimiter).filter(Boolean),
  ];
  const extensions = ["", ...(process.env.PATHEXT ?? DEFAULT_PATHEXT).split(win32.delimiter)];
  return directories.some((directory) =>
    extensions.some((extension) => fileExists(win32.join(directory, `${command}${extension}`))),
  );
}
