// 由 tsup 的 inject 放进主进程和各个后台进程入口的最前面。
// 内置的 Node 收到 SIGUSR1 会打开调试端口，这台电脑上的其他程序就能读出进程里的凭据；Electron 不理会
// --disable-sigusr1，只有接管这个信号才拦得住。开发时用的 --inspect、MCODE_DEBUG 不受影响。
process.on("SIGUSR1", () => undefined);
