import { readdir, readFile } from "node:fs/promises";
import { LibraryError } from "@mcode/shared";
import type { PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

let loading: Promise<PdfJs> | undefined;

/**
 * pdf.js 加载时会构造 DOMMatrix，缺少 ImageData、Path2D 会打印警告。取文字用不到它们的功能，
 * 只需要类存在；真正的实现来自原生 canvas，两端的安装包都不带。
 */
function loadPdfJs(): Promise<PdfJs> {
  loading ??= (async () => {
    const scope = globalThis as Record<string, unknown>;
    for (const name of ["DOMMatrix", "ImageData", "Path2D"]) scope[name] ??= class {};
    // 已经在独立线程里，让 pdf.js 直接在当前线程解析，不再起自己的 worker。
    scope.pdfjsWorker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
    return import("pdfjs-dist/legacy/build/pdf.mjs");
  })();
  return loading;
}

export interface OpenedPdf {
  document: PDFDocumentProxy;
  /** 把文字坐标换算到页面坐标（原点在左上角，已考虑页面旋转）。 */
  transform(viewport: readonly number[], text: readonly number[]): number[];
  /** 读取失败的字形映射；不为空说明有文字没有取出来。 */
  missingCMaps: ReadonlySet<string>;
}

/**
 * 打开 PDF。字形映射必须显式从本地读：pdf.js 在 Electron 里会改用 fetch，
 * 读不到时整行中文静默消失而不报错。
 */
export async function openPdf(bytes: Uint8Array, cmapUrl: URL): Promise<OpenedPdf> {
  // 目录不在说明安装不完整，继续解析只会得到缺字的结果。
  await readdir(cmapUrl).catch(() => {
    throw new LibraryError("internal");
  });
  const missingCMaps = new Set<string>();
  class LocalCMapReader {
    async fetch({ name }: { name: string }) {
      try {
        const file = await readFile(new URL(`${encodeURIComponent(name)}.bcmap`, cmapUrl));
        return { cMapData: new Uint8Array(file), isCompressed: true };
      } catch (error) {
        missingCMaps.add(name);
        throw error;
      }
    }
  }
  const { getDocument, Util } = await loadPdfJs();
  try {
    const document = await getDocument({
      data: new Uint8Array(bytes),
      cMapUrl: cmapUrl.href,
      cMapPacked: true,
      CMapReaderFactory: LocalCMapReader,
      useWorkerFetch: false,
      isEvalSupported: false,
      useSystemFonts: false,
      disableFontFace: true,
      verbosity: 0,
    }).promise;
    return { document, missingCMaps, transform: (a, b) => Util.transform([...a], [...b]) };
  } catch (error) {
    const encrypted = (error as Error).name === "PasswordException";
    throw new LibraryError(encrypted ? "file-encrypted" : "file-corrupt");
  }
}
