import type { WireDocumentContent } from "@mcode/shared/connector-protocol";
import type { ConnectorDocumentContent } from "../contract.js";
import { ConnectorError } from "../connectorError.js";
import { discardHandoff, writeHandoff } from "../files.js";

/** 更长的正文写成文件交过去：一行 JSON 有上限，而且转义后会变大。 */
const MAX_INLINE_CHARS = 1024 * 1024;
const MAX_FILE_BYTES = 100 * 1024 * 1024;

/** 把连接器给的内容换成协议里的样子。取消之后才给出的文件直接删掉，没有人会来读。 */
export async function toWireContent(
  content: ConnectorDocumentContent,
  directory: string,
  signal: AbortSignal,
): Promise<WireDocumentContent> {
  if (signal.aborted) {
    if (content.kind === "file" && "path" in content) await discardHandoff(directory, content.path);
    throw signal.reason;
  }
  const save = async (bytes: Uint8Array) =>
    (await writeHandoff(directory, [bytes], { maxBytes: MAX_FILE_BYTES, signal })).path;

  if (content.kind === "text" && content.text.length > MAX_INLINE_CHARS) {
    const { text, format, ...facts } = content;
    return { ...facts, kind: "file", format, path: await save(Buffer.from(text, "utf8")) };
  }
  if (content.kind === "file" && "bytes" in content) {
    const { bytes, ...rest } = content;
    if (!(bytes instanceof Uint8Array)) throw new ConnectorError("internal");
    return { ...rest, path: await save(bytes) };
  }
  return content;
}
