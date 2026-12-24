import { PRIVATE_QUERY_SOURCES } from "../private-model-request/index.js";

/** 资料库各个用途对应的请求来源。 */
export const LIBRARY_QUERY_SOURCES = {
  read: PRIVATE_QUERY_SOURCES.libraryRead,
  answer: PRIVATE_QUERY_SOURCES.libraryAnswer,
  assist: PRIVATE_QUERY_SOURCES.documentAssistant,
} as const;
