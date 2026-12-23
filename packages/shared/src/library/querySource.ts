/** 资料库发给 CLI 的模型请求来源。CLI 据此不写请求诊断记录，也不为它启动 MCP。 */
export const LIBRARY_QUERY_SOURCES = {
  read: "library_document_read",
  answer: "library_answer",
} as const;

const KNOWN_SOURCES: ReadonlySet<string> = new Set(Object.values(LIBRARY_QUERY_SOURCES));

export function isLibraryQuerySource(querySource: string): boolean {
  return KNOWN_SOURCES.has(querySource);
}
