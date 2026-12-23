import { app, type WebContents } from "electron";
import { isCompanySiteContents } from "./contents.js";

/**
 * 遥测 SDK 会给每个新页面注入采集脚本，并上报访问地址。它没有提供排除页面的选项，
 * 所以在它注册监听的这段时间里，把公司网址页面挡在监听之外。
 */
export async function keepCompanySitesOutOfTelemetry<T>(register: () => Promise<T>): Promise<T> {
  const appOn = app.on;
  const guarded = (event: string, listener: (...args: unknown[]) => void) =>
    Reflect.apply(appOn, app, [
      event,
      event === "web-contents-created"
        ? (...args: unknown[]) => {
            if (!isCompanySiteContents(args[1] as WebContents)) listener(...args);
          }
        : listener,
    ]);
  app.on = guarded as typeof app.on;
  try {
    return await register();
  } finally {
    app.on = appOn;
  }
}
