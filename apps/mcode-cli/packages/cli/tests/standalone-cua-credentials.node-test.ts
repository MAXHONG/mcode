import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import {
  getCapturedMcodeCuaBrokerCredentials,
  MCODE_CUA_IN_PROCESS_BROKER_SOCKET,
  resetCapturedMcodeCuaBrokerCredentialsForTest,
  sanitizeZCodeRuntimeEnv,
} from "@mcode/shared/runtime-env";
import { mintStandaloneCuaCredentialsIfEligible, STANDALONE_CUA_PLATFORMS } from "../src/env.js";

// 规则：docs/design/v2/cua-standalone-in-process-broker.md「形态判定」。
afterEach(() => resetCapturedMcodeCuaBrokerCredentialsForTest());

test("顶层 CLI 在 darwin / win32 / linux 自签进程内凭据组", () => {
  for (const platform of ["darwin", "win32", "linux"] as const) {
    resetCapturedMcodeCuaBrokerCredentialsForTest();
    assert.equal(
      mintStandaloneCuaCredentialsIfEligible({ isProtocol: false, isPluginHost: false, platform }),
      true,
      platform,
    );
    const captured = getCapturedMcodeCuaBrokerCredentials();
    assert.equal(captured.socket, MCODE_CUA_IN_PROCESS_BROKER_SOCKET, platform);
    // authority 必须与 socket 成对存在：plugin-host 只在完整凭据组下恢复 broker socket。
    assert.match(captured.pluginAuthority ?? "", /^[0-9a-f]{32}$/u, platform);
  }
  // 回归：v4.2.0 之前集合缺 linux，Linux 终端里的 mcode 永远拿不到凭据组。
  assert.ok(STANDALONE_CUA_PLATFORMS.has("linux"));
});

test("protocol server 与 plugin-host 不自签（远程机器不得因缺凭据去控制远程桌面）", () => {
  for (const platform of ["darwin", "win32", "linux"] as const) {
    assert.equal(
      mintStandaloneCuaCredentialsIfEligible({ isProtocol: true, isPluginHost: false, platform }),
      false,
    );
    assert.equal(
      mintStandaloneCuaCredentialsIfEligible({ isProtocol: false, isPluginHost: true, platform }),
      false,
    );
  }
  assert.equal(getCapturedMcodeCuaBrokerCredentials().socket, undefined);
});

test("不支持的平台不自签", () => {
  for (const platform of ["freebsd", "openbsd", "aix", "sunos"] as const) {
    assert.equal(
      mintStandaloneCuaCredentialsIfEligible({ isProtocol: false, isPluginHost: false, platform }),
      false,
      platform,
    );
  }
  assert.equal(getCapturedMcodeCuaBrokerCredentials().socket, undefined);
});

test("已捕获宿主凭据时不覆盖（桌面注入优先）", () => {
  sanitizeZCodeRuntimeEnv({
    MCODE_CUA_PERMISSION_BROKER_SOCKET: "/tmp/host.sock",
    MCODE_CUA_PLUGIN_AUTHORITY: "host-authority",
  });
  assert.equal(
    mintStandaloneCuaCredentialsIfEligible({ isProtocol: false, isPluginHost: false, platform: "linux" }),
    false,
  );
  assert.deepEqual(getCapturedMcodeCuaBrokerCredentials(), {
    socket: "/tmp/host.sock",
    pluginAuthority: "host-authority",
  });
});
