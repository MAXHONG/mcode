import type { IPlatformService } from "@mcode/shared";

export interface ExportTextFileResult {
  ok: boolean;
  cancelled?: boolean;
  filePath?: string;
  error?: string;
}

/**
 * 跨平台文本文件导出：
 * 优先走 IPlatformService.saveFile（桌面端弹出原生保存框，Web 端走 saveBrowserFile）；
 * 缺失平台实现时在浏览器环境回退 Blob 下载。
 */
export async function exportTextToFile(
  platform: IPlatformService | null | undefined,
  input: { filename: string; text: string; mimeType?: string },
): Promise<ExportTextFileResult> {
  const bytes = new TextEncoder().encode(input.text);
  if (platform?.saveFile) {
    try {
      const result = await platform.saveFile({
        data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
        suggestedName: input.filename,
      });
      if (result.canceled) return { ok: false, cancelled: true };
      if (result.success) return { ok: true, filePath: result.path };
      return { ok: false, error: result.error ?? "save_failed" };
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  if (typeof document !== "undefined" && typeof URL !== "undefined") {
    const blob = new Blob([bytes], { type: input.mimeType ?? "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = input.filename;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    return { ok: true };
  }

  return { ok: false, error: "save_unsupported" };
}
