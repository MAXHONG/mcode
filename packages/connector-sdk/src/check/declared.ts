import type { HostToConnector } from "@mcode/shared/connector-protocol";
import { RemoteFailure } from "../runtime/peer.js";
import { t } from "./language.js";
import { CALL_MS, type ConnectorProgram } from "./program.js";
import { CheckFailure, type Report } from "./report.js";

const METHOD_NOT_FOUND = -32601;
/** 没有这个方法时会马上回应，不用等到有结果。 */
const PROBE_MS = 1_000;

function isMissing(error: unknown): boolean {
  return error instanceof RemoteFailure && error.rpcCode === METHOD_NOT_FOUND;
}

/** 清单里写了，程序里却没有：用户已经被告知它能做这件事。其余的错误原样抛出。 */
export async function callDeclared<M extends keyof HostToConnector>(
  program: ConnectorProgram,
  declaration: string,
  ...[method, ...rest]: Parameters<typeof program.call<M>>
): Promise<ReturnType<HostToConnector[M]>> {
  try {
    return await program.call(method, ...rest);
  } catch (error) {
    if (!isMissing(error)) throw error;
    throw new CheckFailure([
      t(
        `清单里写了 ${declaration}，程序却没有实现 ${method}`,
        `plugin.json declares ${declaration}, but the program does not implement ${method}`,
      ),
    ]);
  }
}

/** 程序里有，清单里没有写：Mcode 不会调用它，多半是忘了写。没有实现是正常的，不占一行。 */
export async function checkUndeclared<M extends keyof HostToConnector>(
  program: ConnectorProgram,
  report: Report,
  method: M,
  params: Parameters<HostToConnector[M]>[0],
  declaration: string,
): Promise<void> {
  const missing = await program
    .call(method, params, CALL_MS, AbortSignal.timeout(PROBE_MS))
    .then(() => false, isMissing);
  if (missing) return;
  await report.step(method, async (notes) => {
    notes.warn(
      t(
        `实现了，但清单里没有写 ${declaration}，Mcode 不会调用`,
        `implemented, but plugin.json does not declare ${declaration}, so Mcode never calls it`,
      ),
    );
  });
}
