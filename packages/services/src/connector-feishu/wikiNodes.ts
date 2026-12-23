import type { CallScope, FeishuApi } from "./apiClient.js";
import { eachPage, fieldsOf, flagOf, optionalText, pageOf, textOf } from "./payload.js";
import { tokenOf } from "./remoteIds.js";

/** “我的文档库”的固定写法，每个人自己的那一个。 */
export const MY_LIBRARY = "my_library";

const PAGE_SIZE = 50;

export interface WikiNode {
  spaceId: string;
  token: string;
  /** 节点指向的文档；同一篇文档可以出现在好几个节点上。 */
  type: string;
  documentToken: string;
  title: string | null;
  shortcut: boolean;
  hasChildren: boolean;
}

function readNode(value: unknown): WikiNode {
  const node = fieldsOf(value);
  return {
    spaceId: tokenOf(node.space_id),
    token: tokenOf(node.node_token),
    type: textOf(node.obj_type),
    documentToken: tokenOf(node.obj_token),
    title: optionalText(node.title),
    shortcut: textOf(node.node_type) === "shortcut",
    hasChildren: flagOf(node.has_child),
  };
}

export async function readWikiNode(
  api: FeishuApi,
  token: string,
  scope: CallScope,
): Promise<WikiNode> {
  const request = {
    route: "wiki-node",
    path: "/wiki/v2/spaces/get_node",
    query: { token },
  } as const;
  return readNode((await api.data(request, scope)).node);
}

export async function* wikiChildren(
  api: FeishuApi,
  spaceId: string,
  parent: string | null,
  scope: CallScope,
): AsyncGenerator<WikiNode[], void, undefined> {
  const pages = eachPage(async (pageToken) =>
    pageOf(
      await api.data(
        {
          route: "wiki-children",
          path: `/wiki/v2/spaces/${spaceId}/nodes`,
          query: { parent_node_token: parent, page_size: PAGE_SIZE, page_token: pageToken },
        },
        scope,
      ),
      "items",
    ),
  );
  for await (const items of pages) yield items.map(readNode);
}

export interface WikiSpace {
  id: string;
  name: string | null;
  description: string | null;
}

export async function readWikiSpaces(
  api: FeishuApi,
  pageToken: string | null,
  scope: CallScope,
): Promise<{ spaces: WikiSpace[]; next: string | null }> {
  const query = { page_size: PAGE_SIZE, page_token: pageToken };
  const data = await api.data({ route: "wiki-spaces", path: "/wiki/v2/spaces", query }, scope);
  const page = pageOf(data, "items");
  const spaces = page.items.map((item) => {
    const space = fieldsOf(item);
    return {
      id: tokenOf(space.space_id),
      name: optionalText(space.name),
      description: optionalText(space.description),
    };
  });
  return { spaces, next: page.next };
}
