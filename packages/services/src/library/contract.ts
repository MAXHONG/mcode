import {
  ServiceChannels,
  type LibraryDocumentDetail,
  type LibraryDocumentPatch,
  type LibraryImportResult,
  type LibraryListInput,
  type LibraryListResult,
  type LibraryOriginalInput,
  type LibraryOriginalView,
  type LibraryOverview,
  type LibraryPointEdit,
  type LibraryRuleEdit,
  type LibrarySettings,
  type LibraryUploadRequest,
  type LibraryUploadResult,
} from "@mcode/shared";
import { createServiceDescriptor } from "#src/descriptors.js";

/** 资料库内容变化后广播；只表示“请重新读取”，不带正文。 */
export const LIBRARY_BROADCAST_CHANNEL = "state:library";

/**
 * 资料库的界面入口。失败统一抛 LibraryError，message 只含错误码。
 * 除 getOverview、listDocuments、getDocument、readOriginal 外，成功后都会广播 LIBRARY_BROADCAST_CHANNEL。
 */
export interface ILibraryService {
  /** 数量、整理进度、口径和设置；同时在后台检查本机原文件有没有变化，并继续未完成的整理。 */
  getOverview(): Promise<LibraryOverview>;
  /** 按关键词和条件列出文档；同时匹配卡片和要点，命中的要点写在 matches。 */
  listDocuments(input: LibraryListInput): Promise<LibraryListResult>;
  /** 不存在时返回 null。 */
  getDocument(id: string): Promise<LibraryDocumentDetail | null>;
  /**
   * 登记本机文件或文件夹（递归），不复制原文件。单个失败不影响其他文件。
   * 同一路径再次导入时更新原有文档；内容没变则返回 unchanged，不重新整理。
   */
  importFiles(paths: string[]): Promise<LibraryImportResult>;
  /**
   * 分块上传一个文件，bytes 必须是独立的位置参数。offset 必须等于已收到的字节数。
   * 收完最后一块后存入资料库目录并登记，结果写在 completed。
   */
  uploadChunk(request: LibraryUploadRequest, bytes: Uint8Array): Promise<LibraryUploadResult>;
  /** 修改卡片。改过的字段记入 editedFields，重新整理时保留；只改 starred 不算修改字段。 */
  updateDocument(patch: LibraryDocumentPatch): Promise<LibraryDocumentDetail>;
  /**
   * 从资料库移除。不删除用户自己的原文件；上传文件的存放副本一并删除。
   * 移除的在线文档以后同步也不会再加回来，可以在连接里恢复。
   */
  removeDocuments(ids: string[]): Promise<void>;
  /** 重新整理指定文档；正在整理时重新排队。 */
  rereadDocuments(ids: string[]): Promise<void>;
  /** 新增、修改或删除一条要点。用户改过的要点在重新整理时保留。 */
  editPoint(edit: LibraryPointEdit): Promise<LibraryDocumentDetail>;
  /** 新增、修改或删除一条口径，返回最新列表。 */
  editRule(edit: LibraryRuleEdit): Promise<LibraryOverview>;
  /** 指定模型。选中即表示允许把公司资料发给它；readerModel 为 null 时不发送任何内容。 */
  updateSettings(settings: LibrarySettings): Promise<LibraryOverview>;
  /** 重新打开原文，返回定位符所在章节的前后文。 */
  readOriginal(input: LibraryOriginalInput): Promise<LibraryOriginalView>;
}

export const ILibraryService = createServiceDescriptor<ILibraryService>(ServiceChannels.Library);
