import {
  ServiceChannels,
  type ConnectorAccountEdit,
  type ConnectorAddSourcesInput,
  type ConnectorBrowseInput,
  type ConnectorExcludedDocument,
  type ConnectorLogin,
  type ConnectorLoginInput,
  type ConnectorLoginSubmission,
  type ConnectorRemovalPreview,
  type ConnectorRemovalTarget,
  type ConnectorSourceEdit,
  type ConnectorSourcePage,
  type ConnectorsOverview,
} from "@mcode/shared";
import { createServiceDescriptor } from "#src/descriptors.js";

/** 账号、登录步骤或同步状态有变化时广播，只表示“请重新读取”，不带内容。 */
export const CONNECTORS_BROADCAST_CHANNEL = "state:connectors";

/**
 * 连接管理。失败抛 ConnectorError。返回值里没有令牌、密钥、设备码和授权码。
 * 手机远控不提供这个服务。
 */
export interface IConnectorsService {
  getOverview(): Promise<ConnectorsOverview>;

  /** 开始登录；后续步骤从 getOverview().logins 读。同一个连接器同时只保留最近一次。 */
  beginLogin(input: ConnectorLoginInput): Promise<ConnectorLogin>;
  submitLogin(input: ConnectorLoginSubmission): Promise<void>;
  /** 取消进行中的登录，或关掉已经结束的。 */
  dismissLogin(input: { loginId: string }): Promise<void>;

  browseSources(input: ConnectorBrowseInput): Promise<ConnectorSourcePage>;
  addSources(input: ConnectorAddSourcesInput): Promise<void>;
  editSource(input: ConnectorSourceEdit): Promise<void>;
  editAccount(input: ConnectorAccountEdit): Promise<void>;
  previewRemoval(input: ConnectorRemovalTarget): Promise<ConnectorRemovalPreview>;
  /** 用户在资料库里移除、不再同步回来的文档。 */
  listExcluded(input: { accountId: string }): Promise<ConnectorExcludedDocument[]>;
  /** 立即同步一个账号的全部来源；由负责同步的进程执行。 */
  syncNow(input: { accountId: string }): Promise<void>;
}

export const IConnectorsService = createServiceDescriptor<IConnectorsService>(
  ServiceChannels.Connectors,
);
