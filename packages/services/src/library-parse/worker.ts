/**
 * 解析线程入口，由桌面和服务端各自打包成独立文件；解析库只允许从这里引入。
 */
import { parentPort, workerData } from "node:worker_threads";
import { LibraryError } from "@mcode/shared";
import { parseSource } from "./parseSource.js";
import type { ParseReply, ParseRequest, ParseWorkerData } from "./protocol.js";

const cmapUrl = new URL(
  (workerData as ParseWorkerData | null)?.cmapUrl ?? new URL("./pdfjs/cmaps/", import.meta.url),
);

parentPort!.on("message", async ({ id, source, unreadParts }: ParseRequest) => {
  let reply: ParseReply;
  try {
    reply = { id, document: await parseSource(source, unreadParts, cmapUrl) };
  } catch (error) {
    reply =
      error instanceof LibraryError
        ? { id, code: error.code, detail: error.detail }
        : { id, code: "internal" };
  }
  parentPort!.postMessage(reply);
});
