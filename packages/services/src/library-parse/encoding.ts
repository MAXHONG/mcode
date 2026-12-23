import { LibraryError } from "@mcode/shared";

export interface DecodedText {
  text: string;
  /** 解不出来的字符数，大于 0 时要写进 warnings。 */
  damaged: number;
}

/** 个别坏字节不应让整份文件换成另一种编码：坏字符占非 ASCII 字符的比例低于此值仍采用。 */
const MAX_DAMAGED_RATIO = 0.02;

function decodeAs(bytes: Uint8Array, label: string): DecodedText | null {
  let decoder: TextDecoder;
  try {
    decoder = new TextDecoder(label);
  } catch {
    return null;
  }
  const text = decoder.decode(bytes);
  let damaged = 0;
  let nonAscii = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0xfffd) damaged += 1;
    if (code > 0x7f) nonAscii += 1;
  }
  return damaged === 0 || damaged / nonAscii < MAX_DAMAGED_RATIO ? { text, damaged } : null;
}

function markedEncoding(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return "utf-8";
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return "utf-16le";
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return "utf-16be";
  return null;
}

/** 没有 BOM 的 UTF-16：半角字符的零字节集中在奇数位或偶数位；零字节太少的是二进制文件。 */
function unmarkedUtf16(bytes: Uint8Array): string | null {
  let evenZeros = 0;
  let oddZeros = 0;
  const sample = bytes.subarray(0, 4096);
  sample.forEach((byte, index) => {
    if (byte !== 0) return;
    if (index % 2 === 0) evenZeros += 1;
    else oddZeros += 1;
  });
  if (evenZeros + oddZeros < sample.length * 0.02) return null;
  if (oddZeros > evenZeros * 8) return "utf-16le";
  return evenZeros > oddZeros * 8 ? "utf-16be" : null;
}

/**
 * 识别 utf-8、utf-16 和 gb18030（含 gbk、gb2312）；declared 是文件里声明的编码。
 * 先试 utf-8：转过编码的网页常留着旧声明，而 utf-8 字节按 gbk 解多半不报错，只会变成乱码。
 * 含零字节又不是 UTF-16 的是二进制文件，按损坏处理。
 */
export function decodeText(bytes: Uint8Array, declared?: string | null): DecodedText {
  const marked = markedEncoding(bytes);
  const binaryLike = !marked && bytes.includes(0);
  const candidates = marked
    ? [marked]
    : binaryLike
      ? [unmarkedUtf16(bytes)]
      : ["utf-8", declared, "gb18030"];
  for (const label of candidates) {
    const decoded = label ? decodeAs(bytes, label) : null;
    if (decoded && !decoded.text.includes("\0")) return decoded;
  }
  throw new LibraryError("file-corrupt");
}
