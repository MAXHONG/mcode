/** Word 自动编号的数字写法（ST_NumberFormat 中常见的部分）；未列出的写法按阿拉伯数字显示。 */

const DIGITS = "〇一二三四五六七八九";
const LEGAL_DIGITS = "零壹贰叁肆伍陆柒捌玖";
const STEMS = "甲乙丙丁戊己庚辛壬癸";
const BRANCHES = "子丑寅卯辰巳午未申酉戌亥";
const ROMAN: ReadonlyArray<readonly [number, string]> = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];

function roman(value: number): string {
  let rest = value;
  let text = "";
  for (const [size, symbol] of ROMAN) {
    while (rest >= size) {
      text += symbol;
      rest -= size;
    }
  }
  return text;
}

/** 1→a、26→z、27→aa、28→bb，与 Word 一致。 */
function letters(value: number): string {
  const index = (value - 1) % 26;
  return String.fromCharCode(97 + index).repeat(Math.floor((value - 1) / 26) + 1);
}

function chinese(value: number, digits: string, units: readonly string[]): string {
  let text = "";
  let pendingZero = false;
  const places = String(value).split("").map(Number);
  places.forEach((digit, index) => {
    const unit = units[places.length - 1 - index]!;
    if (digit === 0) {
      pendingZero = text !== "";
      return;
    }
    if (pendingZero) text += "零";
    pendingZero = false;
    text += digits[digit]! + unit;
  });
  // 十到十九读作“十一”，不读“一十一”。
  return text.startsWith("一十") ? text.slice(1) : text;
}

function pick(symbols: string, value: number): string | null {
  return [...symbols][value - 1] ?? null;
}

/** 从 first 开始的连续码位，超出 count 时没有对应字符。 */
function sequence(first: number, count: number, value: number): string | null {
  return value <= count ? String.fromCodePoint(first + value - 1) : null;
}

function special(value: number, format: string): string | null {
  switch (format) {
    case "decimalZero":
      return String(value).padStart(2, "0");
    case "upperRoman":
      return roman(value).toUpperCase();
    case "lowerRoman":
      return roman(value);
    case "upperLetter":
      return letters(value).toUpperCase();
    case "lowerLetter":
      return letters(value);
    case "chineseCounting":
    case "chineseCountingThousand":
    case "taiwaneseCounting":
    case "taiwaneseCountingThousand":
    case "japaneseCounting":
      return value < 10_000 ? chinese(value, DIGITS, ["", "十", "百", "千"]) : null;
    case "chineseLegalSimplified":
      return value < 10_000 ? chinese(value, LEGAL_DIGITS, ["", "拾", "佰", "仟"]) : null;
    case "ideographDigital":
    case "taiwaneseDigital":
    case "japaneseDigitalTenThousand":
      return String(value).replace(/\d/gu, (digit) => DIGITS[Number(digit)]!);
    case "ideographTraditional":
      return pick(STEMS, value);
    case "ideographZodiac":
      return pick(BRANCHES, value);
    case "decimalEnclosedCircle":
    case "decimalEnclosedCircleChinese":
      return sequence(0x2460, 20, value);
    case "decimalEnclosedParen":
      return sequence(0x2474, 20, value);
    case "decimalEnclosedFullstop":
      return sequence(0x2488, 20, value);
    case "ideographEnclosedCircle":
      return sequence(0x3280, 10, value);
    case "decimalFullWidth":
    case "decimalFullWidth2":
      return String(value).replace(/\d/gu, (digit) => String.fromCharCode(0xff10 + Number(digit)));
    default:
      return null;
  }
}

export function formatNumber(value: number, format: string): string {
  return (value > 0 ? special(value, format) : null) ?? String(value);
}
