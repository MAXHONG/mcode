import type { IConnectorsService } from "./contract.js";

/** 示例：界面收到广播后重新读取，并找出需要用户处理的账号。 */
export async function accountsNeedingAttention(service: IConnectorsService): Promise<string[]> {
  const { accounts } = await service.getOverview();
  return accounts
    .filter((account) => !account.signedIn || account.issue)
    .map((account) => account.id);
}
