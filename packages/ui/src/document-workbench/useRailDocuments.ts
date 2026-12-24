import { useEffect, useMemo, useState } from "react";
import { DOCUMENT_ASSISTANT_BROADCAST_CHANNEL, LIBRARY_BROADCAST_CHANNEL } from "@mcode/services";
import type { AssistantDocument, AssistantDocumentGroups } from "@mcode/shared";
import { subscribeServiceChanges, useServiceQuery } from "@/panel-kit/index.js";
import { railDocumentOf, type RailDocument } from "./RailItem.js";
import { useWorkbenchServices } from "./useWorkbenchServices.js";
import { reportWorkbenchFailure, type WorkbenchFailure } from "./workbenchErrors.js";
import type { RailGrouping } from "./workbenchMemory.js";

/** 停止打字这么久才查，不跟着每个字查。 */
const TYPING_MS = 400;

function useSettled(value: string): string {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), TYPING_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

export function useRailDocuments(typed: string) {
  const { documents, broadcast } = useWorkbenchServices();
  const query = useSettled(typed.trim());
  const load = useMemo(
    () => (documents ? () => documents.listDocuments({ query }) : null),
    [documents, query],
  );
  const result = useServiceQuery<AssistantDocumentGroups, WorkbenchFailure>(load, {
    broadcast,
    channel: DOCUMENT_ASSISTANT_BROADCAST_CHANNEL,
    active: true,
    keepPrevious: true,
    report: (error) => reportWorkbenchFailure("list-documents", error),
  });
  // 收藏、整理、新登记的文档归资料库广播。
  const { refresh } = result;
  useEffect(
    () =>
      broadcast
        ? subscribeServiceChanges(broadcast, LIBRARY_BROADCAST_CHANNEL, () => void refresh(), 1_000)
        : undefined,
    [broadcast, refresh],
  );
  return result;
}

export interface RailGroup {
  key: string;
  /** 固定几组的文案 id；按类型、部门分的写原文。 */
  kind: "used" | "related" | "found" | "starred" | "recent" | "others" | "value";
  label: string | null;
  documents: RailDocument[];
}

/** 排成几组。一篇只出现在最靠前的一组；分类只用在“其他文档”上，前面几组说明的是为什么排在前面。 */
export function railGroupsOf(
  groups: AssistantDocumentGroups,
  used: readonly AssistantDocument[],
  { searching, grouping }: { searching: boolean; grouping: RailGrouping },
): RailGroup[] {
  const known = [...groups.related, ...groups.starred, ...groups.recent, ...groups.others];
  if (searching) {
    const documents = groups.related.map(railDocumentOf);
    return documents.length > 0 ? [{ key: "found", kind: "found", label: null, documents }] : [];
  }
  const usedDocuments = used.map((document): RailDocument => {
    const library = known.find((item) => item.id === document.libraryId);
    return library
      ? railDocumentOf(library)
      : {
          id: document.libraryId ?? `task-${document.number}`,
          title: document.title,
          url: document.url,
          connector: document.connector,
          detail: "",
          library: null,
        };
  });
  const shown = new Set(usedDocuments.map((document) => document.id));
  const rest = (documents: AssistantDocumentGroups["others"]) =>
    documents.filter((document) => {
      if (shown.has(document.id)) return false;
      shown.add(document.id);
      return true;
    });
  const result: RailGroup[] = [
    { key: "used", kind: "used", label: null, documents: usedDocuments },
    ...(["related", "starred", "recent"] as const).map(
      (kind): RailGroup => ({
        key: kind,
        kind,
        label: null,
        documents: rest(groups[kind]).map(railDocumentOf),
      }),
    ),
  ];
  const others = rest(groups.others);
  if (grouping === "updated") {
    result.push({
      key: "others",
      kind: "others",
      label: null,
      documents: others.map(railDocumentOf),
    });
  } else {
    const byValue = new Map<string, RailDocument[]>();
    for (const document of others) {
      const value = (grouping === "type" ? document.docType : document.department) ?? "";
      byValue.set(value, [...(byValue.get(value) ?? []), railDocumentOf(document)]);
    }
    // 没有写的放在最后。
    for (const [value, documents] of [...byValue].sort(
      ([left], [right]) => Number(left === "") - Number(right === ""),
    ))
      result.push({ key: `value:${value}`, kind: "value", label: value, documents });
  }
  return result.filter((group) => group.documents.length > 0);
}
