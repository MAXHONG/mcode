/**
 * desktop-company-sites 对外契约：main 里公司网址分区的装配、判断和清除。
 * 规则见 docs/browser-use/2026-12-23-company-sites-spec.md 第 2 节。
 */
import type { EmbeddedBrowserPermissionUiBridge } from "@desktop/main/embeddedBrowserPermissionUiBridge.js";

/** 只传动作、标签页 id 和错误码；不传网址、来源和标题。 */
export interface CompanySiteLogger {
  info: (...args: unknown[]) => void;
  warn: (...args: unknown[]) => void;
}

/** will-attach-webview 的结果。blocked 时调用方必须取消创建。 */
export type CompanySiteWebviewDecision = "not-company-site" | "ready" | "blocked";

export interface CompanySitesSessionOptions {
  /** 权限答复单独存一个文件，和通用内置浏览器分开。 */
  permissionFilePath: string;
  permissionUi: Pick<
    EmbeddedBrowserPermissionUiBridge,
    "promptPermission" | "devicePicker" | "onDisplayMediaRequest"
  >;
  logger: CompanySiteLogger;
}
