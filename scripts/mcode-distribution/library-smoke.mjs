// 资料库的发行包回归：解析线程和 pdf.js 的中文字形映射是单独打包的文件，漏掉时主程序照常启动，
// 只有真正导入文档才会失败；没有指定模型时也不能有任何文档被整理。
import assert from "node:assert/strict";
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { connectWebServices } from "./web-project-smoke.mjs";

const FIXTURES = new URL("../../apps/mcode-cli/packages/office-runtime/fixtures/", import.meta.url);
const NOTES = `# 运营周报\n\n## 异常事件\n\n11月3日网络抖动，影响 18 分钟。\n`;

async function upload(library, fileName, bytes) {
  const chunkBytes = 64 * 1024;
  let uploadId = null;
  let offset = 0;
  for (;;) {
    const chunk = bytes.subarray(offset, offset + chunkBytes);
    const result = await library.uploadChunk(
      { uploadId, fileName, totalBytes: bytes.length, offset },
      new Uint8Array(chunk),
    );
    if (result.completed) return result.completed;
    uploadId = result.uploadId;
    offset = result.nextOffset;
  }
}

async function readText(library, documentId) {
  const view = await library.readOriginal({ documentId });
  return view.blocks.map((block) => block.text).join("\n");
}

export async function checkLibrary({ connection, dataDir }) {
  const { service, dispose } = await connectWebServices(connection);
  const library = service("library");
  try {
    const ids = {};
    for (const [name, bytes] of [
      ["周报.md", Buffer.from(NOTES)],
      ["cjk.pdf", await readFile(new URL("cjk.pdf", FIXTURES))],
      ["report.docx", await readFile(new URL("report.docx", FIXTURES))],
      ["budget.xlsx", await readFile(new URL("budget.xlsx", FIXTURES))],
    ]) {
      const item = await upload(library, name, bytes);
      assert.equal(item.outcome, "added", `${name}: ${JSON.stringify(item)}`);
      ids[name] = item.documentId;
    }
    assert.match(await readText(library, ids["周报.md"]), /11月3日网络抖动/);
    // 这份 PDF 没有内嵌字体，缺少随包的字形映射时中文会整行消失而不报错。
    assert.match(await readText(library, ids["cjk.pdf"]), /[\u4e00-\u9fff]{4,}/);
    assert.ok((await readText(library, ids["report.docx"])).length > 0);
    assert.match(await readText(library, ids["budget.xlsx"]), /\|/);

    const overview = await library.getOverview();
    assert.equal(overview.settings.readerModel, null);
    assert.deepEqual(
      [overview.counts.total, overview.counts.queued, overview.queue.pauseReason],
      [4, 4, "model-not-selected"],
    );
    // 没有指定模型时不应拉起 Agent 去整理，也就不会留下模型请求记录。
    await assert.rejects(access(join(dataDir, "cli", "rollout")), { code: "ENOENT" });

    await library.removeDocuments(Object.values(ids));
    assert.equal((await library.getOverview()).counts.total, 0);
  } finally {
    await dispose();
  }
}
