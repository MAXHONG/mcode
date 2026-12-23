import type { CallScope, FeishuApi } from "./apiClient.js";
import { eachPage, fieldsOf, optionalText, pageOf, textOf } from "./payload.js";
import { tokenOf } from "./remoteIds.js";

export interface DriveEntry {
  type: string;
  token: string;
  name: string | null;
  url: string | null;
  /** 快捷方式的 type 和 token 已经换成它指向的那一篇。 */
  shortcut: boolean;
}

function readEntry(value: unknown): DriveEntry {
  const entry = fieldsOf(value);
  const shortcut = textOf(entry.type) === "shortcut";
  const target = shortcut ? fieldsOf(entry.shortcut_info) : null;
  return {
    type: textOf(target ? target.target_type : entry.type),
    token: tokenOf(target ? target.target_token : entry.token),
    name: optionalText(entry.name),
    url: optionalText(entry.url),
    shortcut,
  };
}

/** 根目录要先换成它的 token：不带 token 列根目录时，平台不分页，也不给出快捷方式。 */
export async function readRootFolder(api: FeishuApi, scope: CallScope): Promise<string> {
  const request = { route: "drive-root", path: "/drive/explorer/v2/root_folder/meta" } as const;
  return tokenOf((await api.data(request, scope)).token);
}

export async function* driveChildren(
  api: FeishuApi,
  folder: string,
  scope: CallScope,
): AsyncGenerator<DriveEntry[], void, undefined> {
  const pages = eachPage(async (pageToken) =>
    pageOf(
      await api.data(
        {
          route: "drive-children",
          path: "/drive/v1/files",
          query: { folder_token: folder, page_size: 200, page_token: pageToken },
        },
        scope,
      ),
      "files",
      "next_page_token",
    ),
  );
  for await (const files of pages) yield files.map(readEntry);
}
