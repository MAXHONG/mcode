import type { ConnectorPluginEntry } from "@mcode/shared";
import type { IConnectorPluginsService } from "./contract.js";

/** 示例：允许用户刚刚看过的那一份；看的时候插件又变了会抛 conflict，要重新给用户看。 */
export async function allowReviewed(
  service: IConnectorPluginsService,
  reviewed: ConnectorPluginEntry,
): Promise<void> {
  await service.decidePlugin({ id: reviewed.id, digest: reviewed.digest, allow: true });
}
