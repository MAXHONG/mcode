import { ServiceChannels } from "@mcode/shared";
import { createServiceDescriptor } from "../descriptors.js";

/**
 * 凭据管理服务
 *
 * 提供 key-value 形式的凭据读写。
 * 实现端（host process）负责加密存储细节，
 * 消费端（renderer）只通过 RPC 调用，不指定存储位置；确认恢复后可展示备份回执。
 */
export interface ICredentialService {
  /** 只读检测整份容器；不把普通 IO 错误或单字段解密失败当作损坏。 */
  inspectStore(): Promise<{ status: "healthy" } | { status: "corrupt"; fingerprint: string }>;
  /** 用户明确确认后提交损坏指纹；在原锁内备份、核验并重建，旧指纹只返回 changed。 */
  recoverStore(
    fingerprint: string,
  ): Promise<{ status: "changed" } | { status: "recovered"; backupPath: string }>;
  load(key: string): Promise<string | null>;
  save(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
}

export const ICredentialService = createServiceDescriptor<ICredentialService>(
  ServiceChannels.Credential,
);

/** 连接器凭证的键都以它开头，只在 Host 进程内读写。 */
export const CONNECTOR_CREDENTIAL_PREFIX = "connector:";

/**
 * 注册给 RPC 的凭据服务。界面、网页、手机和扩展都经过它，因此 Host 私有的键不能读，也不能
 * 覆盖或删除。只放行按键读写和整库恢复；批量、比较写入等 Host 内部方法不在返回值里。
 */
export function hidePrivateCredentials(
  service: ICredentialService,
  privateKeys: readonly string[],
): ICredentialService {
  const assertPublic = (key: unknown): void => {
    // 凭据服务读写前会去掉首尾空白，判断必须用同一个结果，否则加个空格就能绕过。
    const name = typeof key === "string" ? key.trim() : "";
    if (
      !name ||
      name.toLowerCase().startsWith(CONNECTOR_CREDENTIAL_PREFIX) ||
      privateKeys.includes(name)
    )
      throw new Error("Host private credential");
  };
  return {
    inspectStore: () => service.inspectStore(),
    recoverStore: (fingerprint) => service.recoverStore(fingerprint),
    load: async (key) => {
      assertPublic(key);
      return service.load(key);
    },
    save: async (key, value) => {
      assertPublic(key);
      return service.save(key, value);
    },
    delete: async (key) => {
      assertPublic(key);
      return service.delete(key);
    },
  };
}

export function scopeCredentialServiceForRpc(
  service: ICredentialService,
  localDesktopRecovery: boolean,
): ICredentialService {
  if (localDesktopRecovery) return service;
  const rejectRecovery = async (): Promise<never> => {
    throw Object.assign(
      new Error("Credential store recovery is only available from local Desktop"),
      {
        kind: "feature_disabled" as const,
      },
    );
  };
  // clientMode 和可自领的 host ticket 都不是恢复授权。所有 RPC 默认只读写，
  // 唯一本机 Desktop MessagePort 发布点显式放行，避免新网络入口漏设限制。
  return {
    load: service.load.bind(service),
    save: service.save.bind(service),
    delete: service.delete.bind(service),
    inspectStore: rejectRecovery,
    recoverStore: rejectRecovery,
  };
}
