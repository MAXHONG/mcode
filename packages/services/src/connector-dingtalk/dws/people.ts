import { ConnectorError } from "@mcode/shared";
import { optionalText } from "../shape.js";
import type { DwsClient, RunOptions } from "./client.js";
import { dws } from "./commands.js";
import { DwsFailure, readResult } from "./report.js";

/** 平台不保证说明发送者是真人还是机器人。说不清时按编号查通讯录，查得到员工编号的才是真人。 */
export class People {
  /** 这次会话里查过的，包括查不到的。 */
  private readonly known = new Map<string, boolean>();

  constructor(private readonly client: DwsClient) {}

  /** 只有确定是本公司的人才返回 true。只试一次：查不了不能耽误收消息，下次遇到再查。 */
  async includes(openId: string, options: RunOptions): Promise<boolean> {
    const known = this.known.get(openId);
    if (known !== undefined) return known;
    try {
      const output = await this.client.run(dws.identifyPerson(openId), options);
      const found = optionalText(readResult(output, this.client.now()), "user_id") !== null;
      this.known.set(openId, found);
      return found;
    } catch (error) {
      if (!(error instanceof ConnectorError)) throw error;
      const refused =
        error instanceof DwsFailure &&
        ["forbidden", "unentitled", "rejected", "final"].includes(error.kind);
      if (refused) this.known.set(openId, false);
      return false;
    }
  }
}
