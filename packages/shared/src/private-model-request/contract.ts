/**
 * 带公司内容的模型请求，由服务端直接发给 CLI，不属于任何会话。CLI 据此不写请求诊断记录，
 * 也不为它启动 MCP。新增用途时加在这里，否则内容会被写进诊断日志。
 */
export const PRIVATE_QUERY_SOURCES = {
  libraryRead: "library_document_read",
  libraryAnswer: "library_answer",
  inboxTriage: "inbox_triage",
  inboxDraft: "inbox_draft",
  inboxDigest: "inbox_digest",
  documentAssistant: "document_assistant",
} as const;

export type PrivateQuerySource = (typeof PRIVATE_QUERY_SOURCES)[keyof typeof PRIVATE_QUERY_SOURCES];

const KNOWN_SOURCES: ReadonlySet<string> = new Set(Object.values(PRIVATE_QUERY_SOURCES));

export function isPrivateQuerySource(querySource: string): boolean {
  return KNOWN_SOURCES.has(querySource);
}
