import type { ConnectorDefinition } from "./contract.js";
import { ConnectorError } from "./connectorError.js";
import { Dispatcher } from "./runtime/dispatcher.js";
import { LineSplitter } from "./runtime/lines.js";
import { MAX_LINE_BYTES, MethodNotFound, Peer } from "./runtime/peer.js";

/**
 * 连接器程序的入口，每个程序调用一次。从标准输入读 Mcode 的请求，把结果写到标准输出。
 * 标准输出从此只归协议使用；console.log 会改写到标准错误，Mcode 只记标准错误的行数。
 */
export function defineConnector(definition: ConnectorDefinition): void {
  const writeOutput = process.stdout.write.bind(process.stdout);
  process.stdout.write = process.stderr.write.bind(process.stderr) as typeof process.stdout.write;

  const peer: Peer = new Peer((line) => void writeOutput(`${line}\n`), {
    async onRequest(method, params, signal) {
      if (method === "shutdown") {
        peer.cancelOthers(signal);
        await dispatcher.shutdown();
        // 先让这次的回应写出去；管道写完才退出，否则可能只写了一半。
        setImmediate(() => writeOutput("", () => process.exit(0)));
        return {};
      }
      try {
        return await dispatcher.handle(method, params, signal);
      } catch (error) {
        if (!signal.aborted) explain(method, error);
        throw error;
      }
    },
    // 协议里没有 Mcode 发给连接器的通知；以后加了，旧连接器忽略即可。
    onNotification: () => undefined,
    onInvalid: (reason) => console.error(`ignored a line from Mcode: ${reason}`),
  });
  const dispatcher: Dispatcher = new Dispatcher(definition, peer);

  const lines = new LineSplitter(
    MAX_LINE_BYTES,
    (line) => peer.receive(line),
    () => console.error("ignored a line from Mcode: too long"),
  );
  process.stdin.on("data", (chunk: Buffer) => lines.push(chunk));
  // Mcode 没了，令牌也交不回去：留着只会变成没人管的进程。
  process.stdin.on("end", () => process.exit(0));
  process.stdin.on("error", () => process.exit(0));
}

/** 写到标准错误，给开发者看：只有 check 命令会显示它。 */
function explain(method: string, error: unknown): void {
  if (error instanceof MethodNotFound) return;
  if (!(error instanceof ConnectorError)) {
    console.error(`${method} failed:`, error);
    return;
  }
  const cause = error.cause instanceof Error ? causeCode(error.cause) : null;
  console.error(`${method} failed: ${error.code}${cause ? ` (${cause})` : ""}`);
}

/** fetch 的失败原因在更里面一层；只取代码，message 里可能有网址。 */
function causeCode(error: Error): string {
  const inner = error.cause instanceof Error ? error.cause : error;
  return "code" in inner && typeof inner.code === "string" ? inner.code : inner.name;
}
