import { ConnectorError } from "@mcode/shared";
import type { NodeReader } from "../nodeReader.js";
import type { DingtalkNode } from "../nodes.js";
import { isDocsLink, parseLink } from "../sources.js";
import type { CallOptions } from "../toolClient.js";

/**
 * 是不是钉钉文档的网址，不联网。知识库、分享短链、老式的编辑器地址也算，只是里面没有文档编号。
 */
export function recognizeDocument(url: string): { remoteId: string | null } | null {
  if (!isDocsLink(url)) return null;
  try {
    const target = parseLink(url);
    // 老式地址要整段交给平台去认，不是编号。
    const known = target.kind === "node" && !target.node.includes("/");
    return { remoteId: known ? target.node : null };
  } catch {
    return { remoteId: null };
  }
}

export async function locateDocument(
  nodes: NodeReader,
  url: string,
  options: CallOptions,
): Promise<DingtalkNode> {
  const target = parseLink(url);
  if (target.kind !== "node") throw new ConnectorError("link-unsupported");
  const node = await nodes.resolve(target.node, options);
  if (node.folder) throw new ConnectorError("link-unsupported");
  return node;
}
