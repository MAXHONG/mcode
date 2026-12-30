#!/usr/bin/env node
/**
 * 检查线上的插件市场：清单能下载、签名有效、每个插件包都和清单里的哈希一致。只读，不需要密钥。
 *
 *   node scripts/plugins/probe.mjs
 *
 * 发应用版本之前也会运行它。发现问题只提醒，退出码始终是 0：市场暂时打不开时，应用照常发布，
 * 客户端会继续用上一份清单。
 */
import { sha256Hex } from "../ci/r2-client.mjs";
import { TRUSTED_UPDATE_PUBLIC_KEYS } from "../mcode-distribution/update-signature.mjs";
import { MANIFEST_KEY, publicUrl, readSignedMarketplace } from "./marketplace.mjs";

async function download(url) {
  const response = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(20_000) });
  if (response.status !== 200) throw new Error(`${url} 返回 ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

try {
  const text = (await download(publicUrl(MANIFEST_KEY))).toString("utf8");
  const { document, revision } = readSignedMarketplace(text, TRUSTED_UPDATE_PUBLIC_KEYS);
  for (const { name, version, source } of document.plugins) {
    if (sha256Hex(await download(source.url)) !== source.sha256) {
      throw new Error(`${name} ${version} 的插件包和清单里的哈希不同`);
    }
  }
  console.log(`插件市场正常：版次 ${revision}，${document.plugins.length} 个插件`);
} catch (error) {
  console.log(
    `::warning::插件市场有问题，不影响发布应用：${error.message}。处理方法见 docs/plugins/connector-marketplace-publishing.md`,
  );
}
