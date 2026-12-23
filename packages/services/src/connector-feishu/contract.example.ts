import type { ConnectorSessionContext } from "#src/connectors/driver.js";
import { createFeishuDriver } from "./index.js";

/** 示例：打开一个已登录的账号，列出第一个知识库里的文档标题。 */
export async function titlesInFirstWiki(context: ConnectorSessionContext): Promise<string[]> {
  const session = createFeishuDriver().open(context);
  const { documents } = session;
  const titles: string[] = [];
  try {
    if (!documents) return titles;
    const { items } = await documents.listSources(null, context.signal);
    const wiki = items.find((item) => item.kind === "library");
    if (!wiki) return titles;
    for await (const batch of documents.list(wiki, context.signal)) {
      titles.push(...batch.map((item) => item.title));
    }
    return titles;
  } finally {
    await session.close();
  }
}
