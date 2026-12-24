const FAILED_TO_LOAD = /^Failed to load URL: .* with error: (\w+)$/s;

/**
 * 网页打不开时，Electron 自己会把完整网址当警告写到主进程的错误输出，Linux 上会进系统日志。
 * 登录跳回本机的地址里有一次性授权码，公司网址也不该留下。警告里分不出是哪个分区的页面，所以一律只留错误码。
 */
export function keepUrlsOutOfLoadWarnings(): void {
  const { emitWarning } = process;
  process.emitWarning = (warning: string | Error, ...rest: unknown[]) => {
    const code = typeof warning === "string" ? FAILED_TO_LOAD.exec(warning)?.[1] : undefined;
    Reflect.apply(emitWarning, process, [
      code ? `Failed to load a page: ${code}` : warning,
      ...rest,
    ]);
  };
}
