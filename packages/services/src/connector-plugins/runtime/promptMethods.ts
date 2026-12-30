import { ConnectorError } from "@mcode/shared";
import { z } from "zod";
import type { ConnectorPrompter } from "#src/connectors/driver.js";
import { onRequest, type RequestEntry } from "./hostMethods.js";
import { bilingual, line, requiredLine, text, timestamp } from "./wireText.js";

const MAX_TITLE_CHARS = 100;
const MAX_DESCRIPTION_CHARS = 2_000;
const MAX_URL_CHARS = 8_192;
const MAX_USER_CODE_CHARS = 100;
const MAX_FIELDS = 20;

const title = bilingual(requiredLine(MAX_TITLE_CHARS));
const description = bilingual(text(MAX_DESCRIPTION_CHARS));
const url = z.string().max(MAX_URL_CHARS);

const formSchema = z.object({
  title,
  description,
  problem: description.optional(),
  fields: z
    .array(
      z.object({
        key: z.string().regex(/^[\w-]{1,64}$/u),
        title,
        secret: z.boolean(),
        required: z.boolean(),
      }),
    )
    .min(1)
    .max(MAX_FIELDS)
    .refine((fields) => new Set(fields.map(({ key }) => key)).size === fields.length),
});

/**
 * 登录中请用户做的事，只在 signIn 进行时可用。url 是不是官方域名由核心的 LoginFlow 按
 * descriptor.loginHosts 核对，和内置驱动走同一处，这里不重复。
 */
export function promptRequests(current: () => ConnectorPrompter | null): RequestEntry[] {
  const prompter = () => {
    const active = current();
    if (!active) throw new ConnectorError("conflict");
    return active;
  };
  return [
    onRequest(
      "prompt/scan",
      z.object({
        title,
        description,
        url,
        userCode: line(MAX_USER_CODE_CHARS).nullable(),
        expiresAt: timestamp,
      }),
      async (step) => {
        prompter().scan(step);
        return {};
      },
    ),
    onRequest("prompt/prepareCallback", z.object({}), () => prompter().prepareCallback()),
    onRequest("prompt/browser", z.object({ title, description, url }), (step) =>
      prompter().browser(step),
    ),
    onRequest("prompt/form", formSchema, async (step) => ({
      values: await prompter().form(step),
    })),
    onRequest("prompt/confirm", z.object({ title, description, action: title }), async (step) => {
      await prompter().confirm(step);
      return {};
    }),
    onRequest("prompt/working", z.object({}), async () => {
      prompter().working();
      return {};
    }),
  ];
}
