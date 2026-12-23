import type { XmlNode } from "./xml.js";

/** 审批表常用 Wingdings 符号当复选框，比较符号常来自 Symbol 字体；字符本身在私有区，不换掉就看不出来。 */
const SYMBOLS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  wingdings: {
    "6C": "●",
    "6E": "■",
    "6F": "☐",
    "71": "❑",
    "75": "◆",
    "9F": "•",
    A7: "▪",
    A8: "☐",
    D8: "➢",
    DF: "←",
    E0: "→",
    E1: "↑",
    E2: "↓",
    F0: "⇨",
    FB: "✗",
    FC: "✓",
    FD: "☒",
    FE: "☑",
  },
  "wingdings 2": { "50": "✓", "52": "☑", "54": "☒", A3: "☐" },
  symbol: {
    "44": "Δ",
    "57": "Ω",
    "61": "α",
    "62": "β",
    "67": "γ",
    "6D": "μ",
    "70": "π",
    A2: "′",
    A3: "≤",
    A5: "∞",
    AB: "↔",
    AC: "←",
    AD: "↑",
    AE: "→",
    AF: "↓",
    B0: "°",
    B1: "±",
    B2: "″",
    B3: "≥",
    B4: "×",
    B7: "•",
    B8: "÷",
    B9: "≠",
    BA: "≡",
    BB: "≈",
    CE: "∈",
    D6: "√",
    D7: "⋅",
    E5: "∑",
  },
};

/** 认不出的写成占位符，让人看得出这里少了一个字符。 */
export function symbolText(node: XmlNode): string {
  const font = (node.attributes["w:font"] ?? "").toLowerCase();
  const code = Number.parseInt(node.attributes["w:char"] ?? "", 16);
  if (!Number.isFinite(code) || code === 0) return "";
  const known = SYMBOLS[font]?.[(code & 0xff).toString(16).toUpperCase()];
  if (known) return known;
  // 普通字体里的 w:char 就是 Unicode；私有区的码位只有原字体认得。
  const isPrivate = SYMBOLS[font] || (code >= 0xe000 && code <= 0xf8ff) || code > 0x10ffff;
  return isPrivate ? "\uFFFD" : String.fromCodePoint(code);
}
