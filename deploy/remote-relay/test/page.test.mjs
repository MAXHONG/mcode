// 手机页分流回归：3.15.x 电脑端拿旧页面，4.x 及未带版本的拿新页面，两份页面的资源都能加载。
// 默认连本地 `wrangler dev`；PAGE_ORIGIN 可指向线上 https://remote.hjh.im。
import { test } from "node:test";
import assert from "node:assert/strict";

const ORIGIN = process.env.PAGE_ORIGIN ?? "http://127.0.0.1:8787";

async function page(query, path = "/remote/v4") {
  const response = await fetch(`${ORIGIN}${path}${query}`, { redirect: "manual" });
  assert.equal(response.status, 200, `${path}${query}`);
  assert.match(response.headers.get("content-type") ?? "", /^text\/html/);
  const html = await response.text();
  const entry = /<script[^>]+src="(\/remote\/v4\/assets\/index-[^"]+\.js)"/.exec(html)?.[1];
  assert.ok(entry, "页面缺少入口脚本");
  const resources = [...html.matchAll(/(?:src|href)="(\/remote\/v4\/assets\/[^"]+)"/g)].map(
    (m) => m[1],
  );
  return { entry, resources };
}

test("4.x and unversioned links get the current page", async () => {
  const current = await page("?sid=x&app_version=4.2.0");
  for (const query of ["", "?app_version=4.0.0", "?app_version=10.0.0", "?app_version=unknown"]) {
    assert.equal((await page(query)).entry, current.entry, query);
  }
  assert.equal((await page("?app_version=4.2.0", "/remote/v4/")).entry, current.entry);
});

test("3.15.x links get the legacy page", async () => {
  const current = await page("?app_version=4.2.0");
  const legacy = await page("?sid=x&app_version=3.15.1");
  assert.notEqual(legacy.entry, current.entry);
  assert.equal((await page("?app_version=3.15.1", "/remote/v4/")).entry, legacy.entry);
});

test("both pages can load every resource referenced by their html", async () => {
  for (const version of ["3.15.1", "4.2.0"]) {
    const { resources } = await page(`?app_version=${version}`);
    assert.ok(resources.length > 0);
    await Promise.all(
      resources.map(async (path) => {
        const response = await fetch(`${ORIGIN}${path}`);
        await response.arrayBuffer();
        assert.equal(response.status, 200, path);
        assert.match(response.headers.get("content-type") ?? "", /javascript|css/, path);
      }),
    );
  }
});

test("missing assets are 404 instead of the page", async () => {
  const response = await fetch(`${ORIGIN}/remote/v4/assets/missing-asset.js?app_version=3.15.1`);
  await response.arrayBuffer();
  assert.equal(response.status, 404);
});
