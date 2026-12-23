import { ConnectorError } from "@mcode/shared";
import type { ConnectorLogger } from "../connectors/driver.js";
import type { RemoteItem } from "../library/remote.js";
import { ToolFailure } from "./failures.js";
import type { NodeReader } from "./nodeReader.js";
import { type DingtalkNode, readNode, SHORTCUT_EXTENSION, toRemoteItem } from "./nodes.js";
import { type JsonObject, nextPageCursor, requireList } from "./shape.js";
import { sourceRoot } from "./sources.js";
import type { CallTool } from "./toolCaller.js";
import type { CallOptions } from "./toolClient.js";

const PAGE_SIZE = 50;

/** 等着列的一个文件夹。path 是它在来源里的位置，来源的根是空字符串。 */
interface PendingFolder {
  args: JsonObject;
  path: string;
}

interface PendingShortcut {
  nodeId: string;
  path: string;
}

/** 把一个来源从头到尾列一遍。正常结束就表示列完整了。 */
export async function* listSource(
  dependencies: { call: CallTool; nodes: NodeReader; logger: ConnectorLogger },
  remoteId: string,
  options: CallOptions,
): AsyncGenerator<readonly RemoteItem[]> {
  const root = sourceRoot(remoteId);
  if (root.kind === "document") yield* listDocument(dependencies.nodes, root.nodeId, options);
  else yield* new TreeListing(dependencies, options).run(root.args);
}

/** 单篇文档。读不到时正常结束，由核实那一步区分是删除还是没有权限。 */
async function* listDocument(
  nodes: NodeReader,
  nodeId: string,
  options: CallOptions,
): AsyncGenerator<readonly RemoteItem[]> {
  let node: DingtalkNode;
  try {
    node = await nodes.read(nodeId, options);
  } catch (error) {
    if (isUnreachable(error)) return;
    throw error;
  }
  yield [toRemoteItem(node, "")];
}

class TreeListing {
  private readonly folders: PendingFolder[] = [];
  /** 快捷方式最后处理：目标本来就在这个来源里时，保留它自己的位置，也少查一次。 */
  private readonly shortcuts: PendingShortcut[] = [];
  private readonly visited = new Set<string>();
  private readonly seen = new Set<string>();
  /** 图片、音视频和压缩包没有文字，不登记。 */
  private media = 0;
  private unreachable = 0;

  constructor(
    private readonly dependencies: { call: CallTool; nodes: NodeReader; logger: ConnectorLogger },
    private readonly options: CallOptions,
  ) {}

  async *run(root: JsonObject): AsyncGenerator<readonly RemoteItem[]> {
    if (typeof root.folderId === "string") this.visited.add(root.folderId);
    try {
      yield* this.listFolder({ args: root, path: "" });
    } catch (error) {
      if (!isCode(error, "document-removed")) throw error;
      throw new ConnectorError("source-not-found", { traceId: error.traceId });
    }
    while (this.folders.length > 0 || this.shortcuts.length > 0) {
      const folder = this.folders.shift();
      if (folder) yield* this.listSubfolder(folder);
      else yield* this.followShortcut(this.shortcuts.shift()!);
    }
    this.dependencies.logger.info("dingtalk-listed", {
      documents: this.seen.size,
      folders: this.visited.size,
      media: this.media,
      unreachable: this.unreachable,
    });
  }

  /**
   * 列到一半被删掉、或者看得到名字却不让进的文件夹：里面没有用户能看的东西，跳过它继续，
   * 否则整个来源永远列不完。原来登记过的文档会因为没列到而逐篇核实。
   */
  private async *listSubfolder(folder: PendingFolder): AsyncGenerator<readonly RemoteItem[]> {
    let started = false;
    try {
      for await (const page of this.listFolder(folder)) {
        started = true;
        yield page;
      }
    } catch (error) {
      if (started || !isUnreachable(error)) throw error;
      this.unreachable++;
    }
  }

  private async *listFolder({ args, path }: PendingFolder): AsyncGenerator<readonly RemoteItem[]> {
    const cursors = new Set<string>();
    let pageToken: string | null = null;
    do {
      const page = await this.dependencies.call(
        "doc",
        "list_nodes",
        { ...args, pageSize: PAGE_SIZE, ...(pageToken ? { pageToken } : {}) },
        this.options,
      );
      const nodes = requireList(page, "nodes").map(readNode);
      pageToken = nextPageCursor(page, cursors);
      yield nodes.flatMap((node) => this.accept(node, path));
    } while (pageToken);
  }

  /** 文件夹和快捷方式排队，文档登记一次。 */
  private accept(node: DingtalkNode, path: string): RemoteItem[] {
    if (node.folder) {
      this.enqueue(node, path);
      return [];
    }
    if (node.extension === SHORTCUT_EXTENSION) {
      this.shortcuts.push({ nodeId: node.id, path });
      return [];
    }
    if (this.seen.has(node.id)) return [];
    if (node.media) {
      this.media++;
      return [];
    }
    this.seen.add(node.id);
    return [toRemoteItem(node, path)];
  }

  private enqueue(folder: DingtalkNode, parentPath: string): void {
    if (this.visited.has(folder.id)) return;
    this.visited.add(folder.id);
    if (!folder.hasChildren) return;
    const path = parentPath ? `${parentPath} / ${folder.title}` : folder.title;
    this.folders.push({ args: { folderId: folder.id }, path });
  }

  private async *followShortcut({
    nodeId,
    path,
  }: PendingShortcut): AsyncGenerator<readonly RemoteItem[]> {
    let target: DingtalkNode;
    try {
      target = await this.dependencies.nodes.resolve(nodeId, this.options);
    } catch (error) {
      if (!isBrokenShortcut(error)) throw error;
      this.unreachable++;
      return;
    }
    yield this.accept(target, path);
  }
}

function isCode(error: unknown, code: ConnectorError["code"]): error is ConnectorError {
  return error instanceof ConnectorError && error.code === code;
}

function isUnreachable(error: unknown): boolean {
  return isCode(error, "document-removed") || isCode(error, "document-forbidden");
}

/**
 * 目标删除、没有权限或信息缺失时，平台让整个查询失败，而且没有公开错误码。
 * 只要不是账号、网络或限流的问题，就当成这个快捷方式坏了，不拖住整个来源。
 */
function isBrokenShortcut(error: unknown): boolean {
  if (!(error instanceof ConnectorError)) return false;
  if (error.code.startsWith("document-")) return true;
  return error instanceof ToolFailure && isCode(error, "platform-failed") && error.kind === "final";
}
