import type { AppSettings } from "@mcode/shared";
import { omitCompanySites, ServiceChannels } from "@mcode/shared";
import { createServiceDescriptor } from "../descriptors.js";

/** Host 私有装配端口：只读取本机已提交目录，禁止递归读取设置或网络。 */
export type WorkspaceSettingsProjection = Pick<
  AppSettings,
  "lastActiveWorkspace" | "lastWorkspaceSession" | "recentProjects" | "lastActiveTabIndex"
>;

export interface ISettingService {
  get(): Promise<AppSettings>;
  /** 完整连接映射写入必须传入原快照和操作版本；服务在锁内比较并递增版本。 */
  update(
    patch: Partial<AppSettings>,
    expectedAccountSettings?: Pick<
      AppSettings,
      | "providerFamilyDomain"
      | "providerFamilyConnectionSelections"
      | "providerFamilyDomainUpdatedAt"
    >,
  ): Promise<void>;
  /** Change the data base directory: copy data from old → new location, then persist the setting. */
  updateDataBaseDir(newDir: string | undefined): Promise<void>;
  /**
   * 读取用户自定义指令（个性化）文件 `~/.mcode/AGENTS.md`。
   * 文件缺失时返回空 content；filePath 用于排查与 Agent 实际读取路径是否一致。
   */
  getUserInstructions(): Promise<{ content: string; filePath: string }>;
  /** 原子写入用户自定义指令（个性化）文件，按需创建 `~/.mcode` 目录。 */
  saveUserInstructions(content: string): Promise<{ filePath: string }>;
}

export const ISettingService = createServiceDescriptor<ISettingService>(ServiceChannels.Setting);

/** 手机远控用的设置服务：公司网址可能是内网地址，只留在电脑上，不给手机看，也不让手机改。 */
export function createMobileSettingService(base: ISettingService): ISettingService {
  return {
    // 逐个转发：远程工作区里 base 是 RPC 代理，展开它得到的是空对象。
    updateDataBaseDir: (newDir) => base.updateDataBaseDir(newDir),
    getUserInstructions: () => base.getUserInstructions(),
    saveUserInstructions: (content) => base.saveUserInstructions(content),
    get: async () => omitCompanySites(await base.get()),
    async update(patch, expectedAccountSettings) {
      if ("companySites" in patch) {
        throw Object.assign(new Error("Company sites can only be changed on the computer"), {
          kind: "feature_disabled" as const,
        });
      }
      await (expectedAccountSettings
        ? base.update(patch, expectedAccountSettings)
        : base.update(patch));
    },
  };
}
