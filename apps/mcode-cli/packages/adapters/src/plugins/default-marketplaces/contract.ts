export interface McodePluginsAdmission {
  /** 缓存里通过签名校验的那份；状态文件丢失时用它的版次兜底。 */
  cached: Record<string, unknown> | undefined;
  /** 刚取到、还没有采用的清单。 */
  manifest: Record<string, unknown>;
  /** CLI 的插件目录，状态文件放在这里。 */
  storageRoot: string;
}
