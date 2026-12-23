import { ConnectorError } from "@mcode/shared";
import { type DingtalkNode, readNode, SHORTCUT_EXTENSION } from "./nodes.js";
import type { CallTool } from "./toolCaller.js";
import type { CallOptions } from "./toolClient.js";

/** 快捷方式最多跟这么多层，防止互相指向。 */
const MAX_SHORTCUT_HOPS = 5;

/** 查一个节点的标题、类型和修改时间，并把快捷方式换成它指向的目标。 */
export class NodeReader {
  constructor(private readonly call: CallTool) {}

  async read(nodeId: string, options: CallOptions): Promise<DingtalkNode> {
    return readNode(await this.call("doc", "get_document_info", { nodeId }, options));
  }

  /** 平台只给快捷方式目标的 id，标题和修改时间要再查一次。 */
  async resolve(nodeId: string, options: CallOptions): Promise<DingtalkNode> {
    let node = await this.read(nodeId, options);
    for (let hop = 0; node.targetId; hop++) {
      if (hop === MAX_SHORTCUT_HOPS) throw new ConnectorError("document-unsupported");
      node = await this.read(node.targetId, options);
    }
    if (node.extension === SHORTCUT_EXTENSION) throw new ConnectorError("document-unsupported");
    return node;
  }
}
