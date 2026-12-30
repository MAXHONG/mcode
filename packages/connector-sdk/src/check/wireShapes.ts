import type { ConnectorIssueCode } from "@mcode/shared/connectors";
import { t } from "./language.js";
import {
  anything,
  flag,
  integer,
  list,
  matching,
  nullable,
  number,
  oneOf,
  optional,
  record,
  type Shape,
  text,
} from "./shape.js";

/**
 * 连接器返回的每样东西应该长什么样，和 Mcode 收到时的规则相同
 * （packages/services/src/connector-plugins/runtime/）。显示用的文字太长时 Mcode 会截断而不是拒绝，
 * 所以这里不查长度。
 */

const MAX_PAGE_ITEMS = 200;
const id = text({ min: 1, max: 1_000 });
const cursor = text({ min: 1, max: 4_096 });
const time = number(0, 8.64e15);
const count = number();
/** 会显示给用户，不能是空的。 */
const name = text({ min: 1 });
const link = nullable(matching(/^https?:\/\//iu, "应为 http(s) 网址或 null", "expected a web URL"));

const page = (item: Shape, extra: Record<string, Shape> = {}) =>
  record({
    items: list(item, { max: MAX_PAGE_ITEMS }),
    nextCursor: optional(cursor),
    complete: optional(oneOf(true)),
    ...extra,
  });

const DOCUMENT_FORMATS = ["markdown", "text", "html", "csv", "docx", "xlsx", "pdf"] as const;

/** 其他格式只登记标题和链接。 */
export function isReadable(item: { format: string; unreadable?: true }): boolean {
  return !item.unreadable && (DOCUMENT_FORMATS as readonly string[]).includes(item.format);
}

export const sourceShape = record({
  remoteId: id,
  kind: oneOf("library", "folder", "document"),
  name,
  url: link,
  detail: nullable(text()),
  personal: optional(oneOf(true)),
});

export const sourcePageShape = page(sourceShape);

export const documentPageShape = page(
  record({
    remoteId: id,
    remoteType: id,
    title: text(),
    url: link,
    format: text(),
    version: id,
    modifiedAt: time,
    sizeBytes: optional(count),
    path: text(),
    unreadable: optional(oneOf(true)),
  }),
);

export const checksShape = record({
  items: list(
    record({
      remoteId: id,
      state: oneOf("present", "removed", "no-access"),
      restricted: optional(flag),
    }),
    { max: MAX_PAGE_ITEMS },
  ),
});

const facts = {
  version: id,
  modifiedAt: time,
  title: optional(text()),
  unreadParts: optional(count),
};

const sheetFields = record({
  name: text(),
  columns: optional(list(text())),
  rows: list(list(text())),
  rowNumbers: optional(list(integer(1))),
  merges: optional(
    list(record({ top: integer(), bottom: integer(), left: integer(), right: integer() })),
  ),
  hiddenRows: optional(list(integer())),
  hidden: optional(flag),
  truncated: flag,
});
const sheet: Shape = (value, path, issues) => {
  const before = issues.length;
  sheetFields(value, path, issues);
  if (issues.length > before) return;
  const { rows, rowNumbers } = value as { rows: unknown[]; rowNumbers?: unknown[] };
  if (rowNumbers && rowNumbers.length !== rows.length)
    issues.push(`${path}.rowNumbers: ${t("要和 rows 一样长", "must be as long as rows")}`);
};

const contentByKind: Record<string, Shape> = {
  "not-modified": record(facts),
  text: record({ ...facts, format: oneOf("markdown", "html", "text"), text: text() }),
  sheets: record({ ...facts, sheets: list(sheet) }),
  file: record({
    ...facts,
    format: oneOf(...DOCUMENT_FORMATS),
    path: text({ min: 1, max: 1_000 }),
  }),
};

export const contentShape: Shape = (value, path, issues) => {
  const before = issues.length;
  record({ kind: oneOf(...Object.keys(contentByKind)) })(value, path, issues);
  if (issues.length > before) return;
  contentByKind[(value as { kind: string }).kind]?.(value, path, issues);
};

export const foundShape = record({ remoteIds: list(id) });

const grantStates = list(
  record({ id, state: oneOf("granted", "missing", "pending-review", "expired") }),
  { max: 50 },
);

export const grantReportShape = record({ states: grantStates });

export const signInShape = record({
  identity: record({
    key: nullable(id),
    name: nullable(text()),
    organization: nullable(text()),
  }),
  grants: grantStates,
  secrets: record({}),
  note: nullable(text()),
  issue: optional(record({ code: text({ min: 1 }) })),
  unverified: optional(flag),
});

const reason = oneOf("encrypted", "restricted", "needs-app", "no-access");
const conversationKind = oneOf("direct", "group");

export const conversationPageShape = page(
  record({
    id,
    title: text(),
    kind: conversationKind,
    muted: flag,
    url: link,
    unreadable: nullable(reason),
  }),
);

export const messageShape = record({
  id,
  conversationId: id,
  conversationTitle: nullable(text()),
  conversationKind,
  threadId: nullable(id),
  sender: record({ id, name: nullable(text()), kind: oneOf("user", "app", "unknown") }),
  mine: flag,
  mentionsMe: flag,
  mentionedDirectly: optional(flag),
  mentionsAll: flag,
  sentAt: time,
  updatedAt: time,
  kind: oneOf("text", "image", "file", "audio", "card", "system", "encrypted", "other"),
  text: text(),
  quote: nullable(
    record({
      messageId: nullable(id),
      senderName: nullable(text()),
      text: text(),
    }),
  ),
  attachments: list(record({ name: text(), sizeBytes: nullable(count) }), {
    max: 100,
  }),
  recalled: flag,
  read: nullable(flag),
});

export const messagePageShape = page(messageShape, {
  gaps: list(record({ conversationId: id, reason }), { max: MAX_PAGE_ITEMS }),
});

export const messageListShape = record({ items: list(messageShape, { max: MAX_PAGE_ITEMS }) });

const bilingual = record({ "zh-CN": name, "en-US": name });
const heading = {
  title: bilingual,
  description: record({ "zh-CN": text(), "en-US": text() }),
};
const formFields = list(
  record({
    key: matching(/^[\w-]{1,64}$/u, "只能用字母、数字、_ 和 -", "use letters, digits, _ and -"),
    title: bilingual,
    secret: flag,
    required: flag,
  }),
  { min: 1, max: 20 },
);
const loginUrl = text({ min: 1, max: 8_192 });

/** 登录时请用户做的事。 */
export const promptShapes: Record<string, Shape> = {
  "prompt/scan": record({
    ...heading,
    url: loginUrl,
    userCode: nullable(text()),
    expiresAt: time,
  }),
  "prompt/browser": record({ ...heading, url: loginUrl }),
  "prompt/form": record({
    ...heading,
    problem: optional(heading.description),
    fields: formFields,
  }),
  "prompt/confirm": record({ ...heading, action: bilingual }),
  "prompt/prepareCallback": anything,
  "prompt/working": anything,
};

const ERROR_CODES: Record<ConnectorIssueCode, boolean> = {
  "signed-out": true,
  offline: true,
  "rate-limited": true,
  "quota-exceeded": true,
  "permission-missing": true,
  "blocked-by-admin": true,
  "platform-changed": true,
  "platform-failed": true,
  "credential-unavailable": true,
  "login-denied": true,
  "login-expired": true,
  "login-failed": true,
  "login-address-mismatch": true,
  "account-mismatch": true,
  "app-unavailable": true,
  "tool-unavailable": true,
  // 只有 Mcode 自己会用。
  "connector-failed": false,
  "connector-disabled": false,
  "source-not-found": true,
  "source-incomplete": true,
  "link-unsupported": true,
  "document-forbidden": true,
  "document-restricted": true,
  "document-removed": true,
  "document-unsupported": true,
  "document-too-large": true,
  "message-refused": true,
  "not-found": true,
  conflict: true,
  busy: true,
  interrupted: true,
  "invalid-request": true,
  internal: true,
};

/** Mcode 不认识的错误码会显示成“连接器自己出错了”，和 internal 一样。 */
export function isKnownErrorCode(code: string): boolean {
  return Object.hasOwn(ERROR_CODES, code) && ERROR_CODES[code as ConnectorIssueCode];
}
