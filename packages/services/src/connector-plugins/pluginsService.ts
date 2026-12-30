import {
  ConnectorError,
  type ConnectorPluginEntry,
  type Locale,
  toZhOrEnLocale,
} from "@mcode/shared";
import { z } from "zod";
import { withCoreNotices } from "#src/connectors/index.js";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type { IConnectorPluginsService } from "./contract.js";
import { failureFields, toConnectorError } from "./failure.js";
import type { PluginInventory } from "./inventory.js";

const decisionSchema = z.strictObject({
  id: z.string().min(1).max(200),
  digest: z.string().regex(/^[a-f0-9]{64}$/u),
  allow: z.boolean(),
});

export function createConnectorPluginsService(deps: {
  inventory: PluginInventory;
  /** 界面现在的语言。 */
  locale(): Promise<Locale>;
  logger: ServiceLogger;
}): IConnectorPluginsService {
  const { inventory, logger } = deps;
  return {
    async listPlugins(): Promise<ConnectorPluginEntry[]> {
      try {
        await inventory.refresh();
      } catch (error) {
        // 读过一次之后，暂时读不到时先显示上一次的，后台会接着重试。
        if (!inventory.items) throw toConnectorError(error, "list", logger);
        logger.warn(undefined, "connector plugins list is stale", failureFields(error));
      }
      // 允许之前看到的说明卡，要和连接时的一样全。
      const items = (inventory.items ?? []).map((item) => ({
        ...item,
        descriptor: item.descriptor && withCoreNotices(item.descriptor),
      }));
      if (items.every(({ reason }) => reason === null))
        return items.map((item) => ({ ...item, reason: null }));
      const locale = toZhOrEnLocale(await deps.locale().catch(() => null));
      return items.map((item) => ({ ...item, reason: item.reason?.[locale] ?? null }));
    },
    async decidePlugin(input) {
      const parsed = decisionSchema.safeParse(input);
      if (!parsed.success) throw new ConnectorError("invalid-request");
      const { id, digest, allow } = parsed.data;
      try {
        await inventory.decide(id, digest, allow);
      } catch (error) {
        throw toConnectorError(error, "decide", logger);
      }
    },
  };
}
