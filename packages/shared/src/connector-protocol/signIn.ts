import type { WireErrorData, WireText } from "./wire.js";

export interface WireGrantState {
  id: string;
  state: "granted" | "missing" | "pending-review" | "expired";
}

export type WireSecrets = Record<string, unknown>;

export interface SignInMethods {
  signIn(params: { grants: string[]; current: WireSecrets | null }): {
    identity: { key: string | null; name: string | null; organization: string | null };
    grants: WireGrantState[];
    secrets: WireSecrets;
    note: string | null;
    /** 登录成了、但有一项授权没成时的原因；整次都没成就直接返回错误。 */
    issue?: WireErrorData;
    /** 分几步授权、又没有办法核对是不是同一个人时写 true，提醒用户自己确认；写 false 和不写一样。 */
    unverified?: boolean;
  };
  revoke(params: Record<string, never>): { revoked: boolean };
}

/** 只能在 signIn 期间调用。 */
export interface PromptMethods {
  "prompt/scan"(params: {
    title: WireText;
    description: WireText;
    url: string;
    userCode: string | null;
    expiresAt: number;
  }): Record<string, never>;
  "prompt/prepareCallback"(params: Record<string, never>): { redirectUri: string; state: string };
  "prompt/browser"(params: { title: WireText; description: WireText; url: string }): {
    code: string;
  };
  "prompt/form"(params: {
    title: WireText;
    description: WireText;
    /** 上一次填的内容哪里不对，界面醒目地显示在表单上方。 */
    problem?: WireText;
    fields: Array<{ key: string; title: WireText; secret: boolean; required: boolean }>;
  }): { values: Record<string, string> };
  "prompt/confirm"(params: {
    title: WireText;
    description: WireText;
    action: WireText;
  }): Record<string, never>;
  "prompt/working"(params: Record<string, never>): Record<string, never>;
}

export interface SecretMethods {
  "secrets/read"(params: Record<string, never>): { secrets: WireSecrets };
  /** 拿到锁内的最新值。60 秒内要 commit 或 abort，否则自动放弃。 */
  "secrets/begin"(params: Record<string, never>): { lease: string; secrets: WireSecrets };
  /** 返回时已经落盘。 */
  "secrets/commit"(params: { lease: string; secrets: WireSecrets }): Record<string, never>;
  "secrets/abort"(params: { lease: string }): Record<string, never>;
}
