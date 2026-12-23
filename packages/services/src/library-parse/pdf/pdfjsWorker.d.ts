/** pdfjs-dist 没有给 worker 入口提供类型；这里只把整个模块交给 pdf.js 自己使用。 */
declare module "pdfjs-dist/legacy/build/pdf.worker.mjs" {
  export const WorkerMessageHandler: unknown;
}
