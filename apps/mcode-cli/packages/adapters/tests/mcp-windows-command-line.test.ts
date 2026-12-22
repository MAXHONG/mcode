import { describe, expect, it } from "vitest";
import { splitWindowsCommandLine } from "../src/mcp/stdio-transport.js";

function split(command: string, args: string[] = [], files: string[] = []) {
  const server = { args, command, cwd: "C:\\work", env: { PATH: "C:\\Windows;C:\\tools" } };
  const result = splitWindowsCommandLine(server, {
    fileExists: (path) => files.includes(path),
    platform: "win32",
  });
  return { args: result.args, command: result.command };
}

describe("splitWindowsCommandLine", () => {
  it("splits a whole command line that starts with a bare command name", () => {
    expect(split("uvx mcp-server-time")).toEqual({ args: ["mcp-server-time"], command: "uvx" });
    expect(split("  npx  -y @scope/pkg ", ["--stdio"])).toEqual({
      args: ["-y", "@scope/pkg", "--stdio"],
      command: "npx",
    });
    expect(split('node "C:\\My Dir\\server.js" --root="C:\\a b" ""')).toEqual({
      args: ["C:\\My Dir\\server.js", "--root=C:\\a b", ""],
      command: "node",
    });
  });

  it("leaves commands alone that are a single program", () => {
    for (const command of [
      "npx",
      "C:\\Program Files\\nodejs\\node.exe",
      '"C:\\Program Files\\nodejs\\node.exe"',
      ".\\my server.cmd",
      "bin/my server",
    ]) {
      expect(split(command, ["a b"])).toEqual({ args: ["a b"], command });
    }
  });

  it("prefers an existing program whose own name contains a space", () => {
    expect(split("my server", [], ["C:\\tools\\my server.EXE"]).command).toBe("my server");
    expect(split("my server.cmd", [], ["C:\\work\\my server.cmd"]).command).toBe("my server.cmd");
  });

  it("does nothing on other platforms", () => {
    const input = { args: [], command: "uvx mcp-server-time" };
    expect(splitWindowsCommandLine(input, { platform: "linux" })).toBe(input);
  });
});
