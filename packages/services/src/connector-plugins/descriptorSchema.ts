import type { ConnectorDescriptor, ConnectorFeature, ConnectorText } from "@mcode/shared";
import { z } from "zod";

/** 协议第 1 版的三类授权。修改文档（edit）和评论（comments）只有内置连接器能用。 */
const FEATURES = ["documents", "messages", "send"] as const satisfies readonly ConnectorFeature[];

/** 说明卡的文字会原样显示给用户看，长度和界面的上限一致，超过的不截断，直接退回给作者。 */
const MAX_TITLE_CHARS = 60;
const MAX_DESCRIPTION_CHARS = 300;
const MAX_NOTICES = 10;
const MAX_GRANTS = 20;
const MAX_LOGIN_HOSTS = 20;

/** 控制符和双向控制符能让一段话显示成另一个意思。 */
const DECEPTIVE = /[\p{Cc}\p{Bidi_Control}]/u;

const line = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine((value) => !DECEPTIVE.test(value), "control characters are not allowed");

const bilingual = (max: number): z.ZodType<ConnectorText> =>
  z.strictObject({ "zh-CN": line(max), "en-US": line(max) });

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const DOMAIN = `(?:${LABEL}\\.)+${LABEL}`;
const HOST = new RegExp(
  `^(?:\\*|localhost(?::\\d{1,5})?|(?:\\*\\.)?${DOMAIN}(?::\\d{1,5})?)$`,
  "u",
);
const LOGIN_HOST = new RegExp(`^(?:${LABEL}\\.)+(?!\\d+$)${LABEL}$`, "u");
/** 登录页按“这个域名和它的子域名”核对，写成公共后缀等于什么都放行。只挡常见的写法。 */
const PUBLIC_SUFFIX = /^(?:ac|co|com|edu|go|gov|ne|net|or|org)\.[a-z]{2}$/u;

/** 声明会连接的网址，只给用户看，不用来限制联网。 */
export const hostSchema = z
  .string()
  .toLowerCase()
  .max(260)
  .regex(HOST, 'must be "*" or a domain name such as api.example.com');

const loginHostSchema = z
  .string()
  .toLowerCase()
  .max(253)
  .regex(LOGIN_HOST, "must be a full domain name such as login.example.com")
  .refine((value) => !PUBLIC_SUFFIX.test(value), "must not be a public suffix");

const documentsSchema = z.strictObject({
  listing: z.enum(["complete", "search"]),
  changes: z.enum(["poll", "push"]),
  search: z.literal(true).optional(),
});

const messagesSchema = z.strictObject({
  receive: z.enum(["poll", "push"]),
  pollSeconds: z
    .strictObject({ active: z.int().min(10).max(3_600), idle: z.int().min(60).max(86_400) })
    .refine((value) => value.idle >= value.active, "idle must not be shorter than active"),
  send: z.strictObject({ notice: bilingual(MAX_DESCRIPTION_CHARS) }).nullable(),
  agents: z.literal(false, "asking bots is not part of connector protocol 1").default(false),
});

const grantSchema = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/u, "invalid grant id"),
  title: bilingual(MAX_TITLE_CHARS),
  description: bilingual(MAX_DESCRIPTION_CHARS),
  feature: z.enum(FEATURES),
  required: z.boolean(),
});

/** plugin.json 里的 descriptor。id、icon、verified 由 Mcode 决定，写了也不采用。 */
export const descriptorSchema = z
  .strictObject({
    id: z.unknown().optional(),
    icon: z.unknown().optional(),
    verified: z.unknown().optional(),
    title: bilingual(MAX_TITLE_CHARS),
    capabilities: z.strictObject({
      documents: documentsSchema.nullable().default(null),
      messages: messagesSchema.nullable().default(null),
    }),
    identity: z.enum(["user", "bot", "app"]),
    approval: bilingual(MAX_DESCRIPTION_CHARS),
    limits: bilingual(MAX_DESCRIPTION_CHARS),
    notices: z.array(bilingual(MAX_DESCRIPTION_CHARS)).max(MAX_NOTICES),
    grants: z.array(grantSchema).min(1).max(MAX_GRANTS),
    loginHosts: z.array(loginHostSchema).max(MAX_LOGIN_HOSTS),
    syncIntervalMinutes: z.int().min(5).max(1_440).optional(),
  })
  .superRefine(({ capabilities, grants }, context) => {
    // 权限列表就是给用户看的“能做什么”：能力和权限必须一一对得上，不能声明了能力却不写权限。
    const supported: Record<(typeof FEATURES)[number], boolean> = {
      documents: capabilities.documents !== null,
      messages: capabilities.messages !== null,
      send: Boolean(capabilities.messages?.send),
    };
    for (const feature of FEATURES) {
      if (supported[feature] === grants.some((grant) => grant.feature === feature)) continue;
      context.addIssue({
        code: "custom",
        path: supported[feature] ? ["grants"] : ["capabilities"],
        message: supported[feature]
          ? `a grant with feature "${feature}" is required by the declared capabilities`
          : `a grant uses feature "${feature}" but the capability is not declared`,
      });
    }
    grants.forEach((grant, index) => {
      if (grants.findIndex((other) => other.id === grant.id) !== index)
        context.addIssue({
          code: "custom",
          path: ["grants", index, "id"],
          message: `duplicate grant id: ${grant.id}`,
        });
    });
  });

export function toDescriptor(
  id: string,
  declared: z.infer<typeof descriptorSchema>,
): ConnectorDescriptor {
  return { ...declared, id, icon: "generic", verified: false };
}
