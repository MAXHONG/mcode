/**
 * Chrome 等程序打印的 PDF 会把汉字写成形状相同的部首码位（文→⽂ U+2F42、黄→⻩ U+2EE9），
 * 画面正确但搜索和引用都对不上。这里换回等价汉字；不做整体 NFKC，它会把全角标点变成半角。
 */

/** 部首补充（U+2E80–2EFF）→ 等价汉字，逐对排列；取自 Unicode EquivalentUnifiedIdeograph.txt。 */
const SUPPLEMENT =
  "⺁厂⺂乛⺃乚⺄乙⺅亻⺆冂⺈刀⺉刂⺊卜⺋㔾⺌小⺍小⺎兀⺏尣⺐尢⺒巳⺓幺⺔彑⺖忄⺗心" +
  "⺘扌⺙攵⺛旡⺜日⺝月⺞歺⺟母⺠民⺡氵⺢氺⺣灬⺤爫⺥爫⺦丬⺧牛⺨犭⺩王⺫目⺬示⺭礻" +
  "⺯糹⺰纟⺱罓⺲罒⺳㓁⺴冗⺶羊⺹耂⺺肀⺻聿⺼肉⺾艹⺿艹⻀艹⻁虎⻂衤⻃覀⻄西⻅见⻆角" +
  "⻈讠⻉贝⻋车⻌辶⻍辶⻎辶⻏邑⻐钅⻑長⻒镸⻓长⻔门⻖阝⻗雨⻘青⻙韦⻚页⻛风⻜飞⻝食" +
  "⻟飠⻠饣⻢马⻣骨⻤鬼⻥鱼⻦鸟⻧卤⻨麦⻩黄⻪黾⻫斉⻬齐⻭歯⻮齿⻯竜⻰龙⻱龜⻲亀⻳龟";

const EQUIVALENT = new Map<string, string>();
for (let index = 0; index < SUPPLEMENT.length; index += 2) {
  EQUIVALENT.set(SUPPLEMENT[index]!, SUPPLEMENT[index + 1]!);
}
for (let code = 0x2f00; code <= 0x2fd5; code += 1) {
  const radical = String.fromCharCode(code);
  EQUIVALENT.set(radical, radical.normalize("NFKC"));
}

export function restoreCjkRadicals(text: string): string {
  return text.replace(/[\u2E80-\u2EFF\u2F00-\u2FD5]/gu, (char) => EQUIVALENT.get(char) ?? char);
}
