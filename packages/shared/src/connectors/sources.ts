import type { ConnectorReadPolicy } from "./contract.js";

/** 选择、修改和停止同步来源时用的对外类型。 */

/** 可以加入同步的来源。 */
export interface ConnectorSourceCandidate {
  /** 连接器自己编码的 id，原样传回 addSources。 */
  remoteId: string;
  kind: "library" | "folder" | "document";
  name: string;
  url: string | null;
  detail: string | null;
  added: boolean;
  /** 这个账号已经在同步它时，是来源 id（ConnectorSource.id）。 */
  sourceId?: string;
  /** 这台电脑上的另一个账号已经在同步它；再加一次，里面的文档会登记两份。 */
  addedByAccountId: string | null;
}

export interface ConnectorSourcePage {
  items: ConnectorSourceCandidate[];
  nextCursor: string | null;
}

export type ConnectorBrowseInput =
  | { accountId: string; kind: "list"; cursor: string | null }
  | { accountId: string; kind: "link"; url: string };

export interface ConnectorAddSourcesInput {
  accountId: string;
  sources: Array<Pick<ConnectorSourceCandidate, "remoteId" | "name" | "url">>;
  readPolicy: ConnectorReadPolicy;
}

/** remove：删除用户没动过的文档，改过的保留；keep：全部保留，标为已停止同步。 */
export type ConnectorDocumentDisposal = "remove" | "keep";

export type ConnectorSourceEdit =
  | { kind: "read-policy"; sourceId: string; readPolicy: ConnectorReadPolicy }
  | { kind: "read-all"; sourceId: string }
  | { kind: "remove"; sourceId: string; documents: ConnectorDocumentDisposal };

export type ConnectorAccountEdit =
  | { kind: "pause"; accountId: string; paused: boolean }
  | { kind: "platform-search"; accountId: string; enabled: boolean }
  | { kind: "monthly-budget"; accountId: string; calls: number | null }
  | { kind: "restore-documents"; accountId: string; remoteIds: string[] }
  | { kind: "sign-out"; accountId: string }
  | { kind: "remove"; accountId: string; documents: ConnectorDocumentDisposal };

export type ConnectorRemovalTarget = { sourceId: string } | { accountId: string };

/** 停止同步前给用户看的数量。 */
export interface ConnectorRemovalPreview {
  removable: number;
  userEdited: number;
  inOtherSources: number;
}

/** 用户从资料库移除、不再同步回来的在线文档。 */
export interface ConnectorExcludedDocument {
  remoteId: string;
  title: string;
}
