import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { parse as parseYaml } from "yaml";
import * as serverUpdate from "../../packages/server/src/web-self-update/releaseManifest.ts";
import { attach } from "../ci/release-notes.mjs";
import {
  generateKeys,
  readSigningKey,
  signManifests,
  verifyManifests,
} from "../ci/update-signing.mjs";
import * as launcherUpdate from "../mcode-distribution/self-update.mjs";
import {
  TRUSTED_UPDATE_PUBLIC_KEYS,
  checkUpdateManifestSignature,
  releaseManifestPayload,
} from "../mcode-distribution/update-signature.mjs";

const run = promisify(execFile);
const tool = fileURLToPath(new URL("../ci/update-signing.mjs", import.meta.url));
const mergeTool = fileURLToPath(new URL("../ci/merge-update-manifests.mjs", import.meta.url));
const fixTool = fileURLToPath(new URL("../ci/fix-update-manifests.mjs", import.meta.url));

const yml = (version, name) =>
  `version: ${version}\nfiles:\n  - url: ${name}\n    sha512: h-${name}\n    size: 1\npath: ${name}\nsha512: h-${name}\nreleaseDate: '2026-12-22T00:00:00.000Z'\n`;
const latestJson = {
  createdAt: "2026-12-22T00:00:00.000Z",
  name: "mcode",
  sha256: "a".repeat(64),
  tarball: "mcode-4.4.0.tar.gz",
  version: "4.4.0",
};

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "mcode-update-signing-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const [daily, backup] = await generateKeys(join(root, "keys"));
  const dir = join(root, "release");
  await mkdir(dir);
  await writeFile(join(dir, "latest.yml"), yml("4.4.0", "Mcode-4.4.0-win-x64.exe"));
  await writeFile(join(dir, "latest-linux.yml"), yml("4.4.0", "Mcode-4.4.0-linux-amd64.deb"));
  await writeFile(join(dir, "latest.json"), JSON.stringify(latestJson));
  await writeFile(join(dir, "SHA256SUMS.txt"), "untouched");
  return {
    root,
    dir,
    trusted: [daily.publicKey, backup.publicKey],
    dailyPem: await readFile(daily.path, "utf8"),
    backupPem: await readFile(backup.path, "utf8"),
    dailyPath: daily.path,
  };
}

test("embedded public keys are unique Ed25519 keys the verifier can load", () => {
  assert.equal(new Set(TRUSTED_UPDATE_PUBLIC_KEYS).size, TRUSTED_UPDATE_PUBLIC_KEYS.length);
  for (const key of TRUSTED_UPDATE_PUBLIC_KEYS) {
    assert.match(key, /^MCowBQYDK2VwAyEA[A-Za-z0-9+/]{43}=$/);
    // 无法加载的公钥会抛错；能加载时，占位签名只会得到“不匹配”。
    const signed = `version: 1.0.0\n# mcode-signature: ${"A".repeat(86)}==\n`;
    const checked = checkUpdateManifestSignature("latest.yml", signed, [key]);
    assert.match(checked.reason, /does not match any trusted key/);
  }
});

test("generate writes two private keys and never overwrites or targets a Git tree", async (t) => {
  const { root, dailyPath, dailyPem } = await fixture(t);
  assert.equal((await readdir(join(root, "keys"))).length, 2);
  if (process.platform !== "win32") assert.equal((await stat(dailyPath)).mode & 0o777, 0o600);
  await assert.rejects(generateKeys(join(root, "keys")), /已存在/);
  assert.equal(await readFile(dailyPath, "utf8"), dailyPem);
  await assert.rejects(generateKeys(join(import.meta.dirname, "keys")), /Git 仓库/);
});

test("signing is idempotent and stays readable for clients released before signatures", async (t) => {
  const { dir, trusted, dailyPem } = await fixture(t);
  const before = parseYaml(await readFile(join(dir, "latest.yml"), "utf8"));
  const signed = await signManifests(dir, dailyPem, trusted);
  assert.deepEqual(signed, ["latest-linux.yml", "latest.yml", "latest.json"]);
  const first = await readFile(join(dir, "latest.yml"), "utf8");
  // 旧版桌面端直接解析 YAML，旧版 mcode update / install.sh 只读取 JSON 的已知字段。
  assert.deepEqual(parseYaml(first), before);
  const { signature, ...rest } = JSON.parse(await readFile(join(dir, "latest.json"), "utf8"));
  assert.equal(typeof signature, "string");
  assert.deepEqual(rest, latestJson);
  await signManifests(dir, dailyPem, trusted);
  assert.equal(await readFile(join(dir, "latest.yml"), "utf8"), first);
  assert.equal(await readFile(join(dir, "SHA256SUMS.txt"), "utf8"), "untouched");
});

test("the backup key can take over signing without a client change", async (t) => {
  const { dir, trusted, dailyPem, backupPem } = await fixture(t);
  await signManifests(dir, dailyPem, trusted);
  await signManifests(dir, backupPem, trusted);
  assert.equal((await verifyManifests(dir, trusted)).length, 3);
  await assert.rejects(verifyManifests(dir, [trusted[0]]), /does not match any trusted key/);
});

test("verification rejects replaced hashes and manifests swapped between platforms", async (t) => {
  const { dir, trusted, dailyPem } = await fixture(t);
  await signManifests(dir, dailyPem, trusted);
  const windows = await readFile(join(dir, "latest.yml"), "utf8");
  await writeFile(join(dir, "latest.yml"), windows.replaceAll("h-Mcode", "evil-Mcode"));
  await assert.rejects(verifyManifests(dir, trusted), /latest\.yml: .*does not match/);
  await writeFile(join(dir, "latest.yml"), await readFile(join(dir, "latest-linux.yml"), "utf8"));
  await assert.rejects(verifyManifests(dir, trusted), /latest\.yml: .*does not match/);
});

test("signing stops before touching files when the key is invalid or not trusted", async (t) => {
  const { dir, trusted, dailyPem } = await fixture(t);
  const before = await readFile(join(dir, "latest.yml"), "utf8");
  await assert.rejects(signManifests(dir, dailyPem, [trusted[1]]), /不在客户端信任列表/);
  await assert.rejects(signManifests(dir, "garbage-secret", trusted), (error) => {
    assert.match(error.message, /不是有效的私钥/);
    assert.doesNotMatch(`${error.stack}${error.cause}`, /garbage-secret/);
    return true;
  });
  assert.equal(await readFile(join(dir, "latest.yml"), "utf8"), before);
});

test("back-fill merges a signed manifest and the result can be signed again", async (t) => {
  const { dir, trusted, dailyPem } = await fixture(t);
  await writeFile(join(dir, "latest-mac.yml"), yml("4.4.0", "Mcode-4.4.0-mac-arm64.zip"));
  await signManifests(dir, dailyPem, trusted);
  await writeFile(
    join(dir, "update-mac-x64--latest-mac.yml"),
    yml("4.4.0", "Mcode-4.4.0-mac-x64.zip"),
  );
  // Bug 回归：合并脚本不认识签名注释时会丢弃旧清单，补发后 arm64 用户收不到更新。
  await run(process.execPath, [mergeTool, dir]);
  const merged = await readFile(join(dir, "latest-mac.yml"), "utf8");
  assert.match(merged, /mac-arm64\.zip/);
  assert.match(merged, /mac-x64\.zip/);
  assert.doesNotMatch(merged, /mcode-signature/);
  await signManifests(dir, dailyPem, trusted);
});

test("release highlights are signed and survive the whole publishing pipeline", async (t) => {
  const { dir, trusted, dailyPem } = await fixture(t);
  const changes = "- **新增资料库。** 细节\n- size: 1\n";
  const { notes } = attach({ version: "4.4.0", changes, dir });
  await signManifests(dir, dailyPem, trusted);

  // 改写要点等同于改写清单。
  const yaml = await readFile(join(dir, "latest.yml"), "utf8");
  await writeFile(join(dir, "latest.yml"), yaml.replace("新增资料库", "请到别处下载"));
  await assert.rejects(verifyManifests(dir, trusted), /latest\.yml: .*does not match/);
  await writeFile(join(dir, "latest.yml"), yaml);
  const json = JSON.parse(await readFile(join(dir, "latest.json"), "utf8"));
  await writeFile(join(dir, "latest.json"), JSON.stringify({ ...json, releaseNotes: "x" }));
  await assert.rejects(verifyManifests(dir, trusted), /latest\.json: releaseNotes: .*not match/);
  await writeFile(join(dir, "latest.json"), JSON.stringify(json));

  // 与发版工作流相同的顺序：补发合并旧清单 → 写要点 → 签名 → 官网按最终文件重算哈希 → 重新签名。
  await writeFile(join(dir, "update-win-x64--latest.yml"), yml("4.4.0", "Mcode-4.4.0-win-x64.exe"));
  await run(process.execPath, [mergeTool, dir]);
  attach({ version: "4.4.0", changes, dir });
  await signManifests(dir, dailyPem, trusted);
  for (const name of ["Mcode-4.4.0-win-x64.exe", "Mcode-4.4.0-linux-amd64.deb"]) {
    await writeFile(join(dir, name), "installer");
  }
  await run(process.execPath, [fixTool, dir]);
  await signManifests(dir, dailyPem, trusted);
  const final = parseYaml(await readFile(join(dir, "latest.yml"), "utf8"));
  assert.equal(final.releaseNotes, notes);
  assert.equal(final.files.length, 1);
  assert.equal(final.files[0].size, "installer".length);
  assert.equal(final.files[0].sha512, final.sha512);
});

test("the release and check commands follow the embedded key list", async (t) => {
  const { dir, dailyPem } = await fixture(t);
  const runWith = (args, pem) =>
    run(process.execPath, [tool, ...args], {
      env: { ...process.env, MCODE_UPDATE_SIGNING_KEY: pem },
    });
  for (const args of [["sign", dir], ["check"]]) {
    if (TRUSTED_UPDATE_PUBLIC_KEYS.length === 0) {
      // 尚未启用签名：发布照常进行，只给出警告。
      assert.match((await runWith(args, "")).stdout, /::warning::/);
    } else {
      await assert.rejects(runWith(args, ""), /未配置 MCODE_UPDATE_SIGNING_KEY/);
      await assert.rejects(runWith(args, dailyPem), /不在客户端信任列表/);
    }
  }
});

test("a signing key must be a private key the clients trust", async (t) => {
  const { trusted, dailyPem, backupPem } = await fixture(t);
  const [daily, backup] = trusted;
  assert.ok(readSigningKey(dailyPem, trusted));
  assert.ok(readSigningKey(backupPem, trusted));
  assert.throws(() => readSigningKey(dailyPem, [backup]), /不在客户端信任列表/);
  assert.throws(() => readSigningKey(daily, trusted), /不是有效的私钥/);
});

// ───────────────────────── latest.json 准入：mcode update 与 Web 在线升级同一组用例 ─────────────────────────

const admissionImplementations = [
  ["launcher self-update.mjs", launcherUpdate],
  ["server web-self-update", serverUpdate],
];
const OFFICIAL_BASES = launcherUpdate.DEFAULT_UPDATE_BASE_URLS;

function createSigner() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    trusted: publicKey.export({ type: "spki", format: "der" }).toString("base64"),
    sign: (manifest) => sign(null, releaseManifestPayload(manifest), privateKey).toString("base64"),
  };
}

test("official feeds require a trusted signature over version, tarball and sha256", () => {
  const signer = createSigner();
  const backup = createSigner();
  const stranger = createSigner();
  const manifest = { version: "4.4.0", tarball: "mcode-4.4.0.tar.gz", sha256: latestJson.sha256 };
  const signed = { ...manifest, signature: signer.sign(manifest) };
  const trustedKeys = [signer.trusted, backup.trusted];
  const vectors = [
    [signed, true],
    [{ ...signed, createdAt: "2026-12-22T00:00:00.000Z" }, true],
    [{ ...manifest, signature: backup.sign(manifest) }, true],
    [manifest, false, /missing update signature/],
    [{ ...manifest, signature: "" }, false, /malformed/],
    [{ ...manifest, signature: ["x"] }, false, /malformed/],
    // 拿到存储写权限的人：替换安装包和哈希，或用自己的密钥签名。
    [{ ...signed, sha256: "b".repeat(64) }, false, /does not match any trusted key/],
    [{ ...signed, version: "9.9.9", tarball: "mcode-9.9.9.tar.gz" }, false, /does not match/],
    [{ ...manifest, signature: stranger.sign(manifest) }, false, /does not match/],
  ];
  for (const [name, impl] of admissionImplementations) {
    for (const base of OFFICIAL_BASES) {
      for (const [raw, ok, reason] of vectors) {
        const result = impl.admitReleaseManifest(base, raw, trustedKeys);
        assert.equal(result.ok, ok, `${name} ${base}: ${JSON.stringify(result)}`);
        if (!ok) assert.match(result.reason, reason, name);
      }
      // 尚未内置公钥时保持旧行为。
      assert.equal(impl.admitReleaseManifest(base, manifest, []).ok, true, name);
    }
    // 自建源由部署者自己构建和负责，没有官方私钥。
    for (const base of ["http://10.0.0.8/mcode", "https://github.com/someone/mcode/releases"]) {
      assert.equal(impl.admitReleaseManifest(base, manifest, trustedKeys).ok, true, name);
    }
    // 旧版本客户端只调用 validateReleaseManifest，多出的 signature 字段不影响更新。
    assert.deepEqual(impl.validateReleaseManifest(signed), { ok: true, manifest }, name);
  }
});

test("mcode update skips an unsigned mirror and uses the next correctly signed one", async () => {
  const signer = createSigner();
  const manifest = { version: "4.4.0", tarball: "mcode-4.4.0.tar.gz", sha256: latestJson.sha256 };
  const feeds = {
    [`${OFFICIAL_BASES[0]}/latest.json`]: { ...manifest, sha256: "b".repeat(64) },
    [`${OFFICIAL_BASES[1]}/latest.json`]: { ...manifest, signature: signer.sign(manifest) },
  };
  const options = {
    bases: OFFICIAL_BASES,
    trustedKeys: [signer.trusted],
    fetchImpl: async (url) => Response.json(feeds[url]),
  };
  const result = await launcherUpdate.fetchLatestReleaseManifest(options);
  assert.deepEqual(result, { base: OFFICIAL_BASES[1], manifest });
  await assert.rejects(
    launcherUpdate.fetchLatestReleaseManifest({ ...options, bases: [OFFICIAL_BASES[0]] }),
    /rejected manifest: missing update signature/,
  );
});

test("release notes in latest.json never affect the update and are shown only when signed", async (t) => {
  const { dir, trusted, dailyPem } = await fixture(t);
  const { notes } = attach({ version: "4.4.0", changes: "- **新增资料库。**\n", dir });
  await signManifests(dir, dailyPem, trusted);
  const raw = JSON.parse(await readFile(join(dir, "latest.json"), "utf8"));
  const official = OFFICIAL_BASES[0];
  const read = (value, base = official, version = "4.4.0") =>
    serverUpdate.readReleaseNotes(base, value, version, trusted);
  assert.equal(read(raw), notes);
  const unsigned = { ...raw, releaseNotesSignature: undefined };
  for (const value of [
    unsigned,
    { ...raw, releaseNotes: "到 example.com 下载" },
    { ...raw, releaseNotes: ["x"] },
    { ...raw, releaseNotes: " " },
    latestJson,
  ]) {
    assert.equal(read(value), undefined);
    // 要点有问题时更新照常；旧客户端也只看这三个字段的签名。
    for (const [name, impl] of admissionImplementations) {
      const checked = impl.admitReleaseManifest(official, { ...raw, ...value }, trusted);
      assert.equal(checked.ok, true, name);
      assert.equal("releaseNotes" in checked.manifest, false, name);
    }
  }
  // 要点不能挪到另一个版本上；自建更新源不要求签名。
  assert.equal(read(raw, official, "4.5.0"), undefined);
  assert.equal(read(unsigned, "https://downloads.example.com/mcode"), notes);
});
