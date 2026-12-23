import type { PrivateModelGateway } from "./contract.js";

/** 示例：先看模型放得下多少，再发一次请求；用户没有指定模型时两步都会抛错。 */
export async function exampleSummarize(
  gateway: PrivateModelGateway<"summary">,
  text: string,
  signal: AbortSignal,
): Promise<string> {
  const model = await gateway.describe("summary");
  const reply = await gateway.generate({
    purpose: "summary",
    messages: [{ role: "user", content: text }],
    maxOutputTokens: Math.min(1_000, model.maxOutputTokens),
    timeoutMs: 60_000,
    signal,
  });
  return reply.text;
}
