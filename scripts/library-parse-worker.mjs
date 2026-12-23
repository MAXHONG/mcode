import { cp } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

const serviceDirectory = resolve(import.meta.dirname, "../packages/services");
const workerEntry = resolve(serviceDirectory, "src/library-parse/worker.ts");

/**
 * 资料库解析线程的 tsup 配置，桌面和服务端共用；entryName 是 outDir 下不带扩展名的产物路径。
 * 解析库全部内联，安装包不需要登记新的运行时依赖；其中的 CommonJS 包会调用 require，
 * ESM 产物里没有这个函数，所以由 banner 补上。
 */
export function libraryParseWorkerConfig({ entryName, outDir }) {
  return {
    name: "library-parse-worker",
    entry: { [entryName]: workerEntry },
    outDir,
    format: "esm",
    platform: "node",
    target: "node22",
    removeNodeProtocol: false,
    splitting: false,
    noExternal: [/.*/],
    banner: {
      js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
    },
    // 没有字形映射时 pdf.js 会静默丢掉整行中文，必须与线程文件放在一起。
    onSuccess: async () => {
      const pdfjs = dirname(
        createRequire(resolve(serviceDirectory, "package.json")).resolve("pdfjs-dist/package.json"),
      );
      const target = resolve(outDir, dirname(entryName), "pdfjs/cmaps");
      await cp(resolve(pdfjs, "cmaps"), target, { recursive: true });
    },
  };
}
