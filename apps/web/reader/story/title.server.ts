// Where a Chinese headline may break (TASK-1043): at 34 or 44 pixels a line that ends in the middle of a word reads
// badly, and browsers break Chinese anywhere. The words are found on the server, once: each browser's own dictionary
// would split them differently and the page would not match its own HTML.
const WORDS = new Intl.Segmenter("zh", { granularity: "word" });
const HAN_START = /^\p{Script=Han}/u;
const LETTER_END = /[\p{Script=Han}\p{Script=Latin}]$/u;
const ONE_HAN = /^\p{Script=Han}$/u;
const OPENING = /[（《“‘(「【]$/;
/** A figure keeps its unit and what it counts: 3|亿|美元, 前三|季度. */
const FIGURE = /(?:[\d.%％][亿万千百]*|[一二三四五六七八九十两几数])$/;
/**
 * The segmenter's dictionary has no mining names and leaves many words in single characters (铂|金, 委员|会, 印|发): one
 * stays with what is before it up to this length, or else opens the next piece.
 */
const PIECE = 8;

/**
 * A name of several words stays on one line (Los|Bronces, （Anglo|American）, Franco-|Nevada), as does a figure and its
 * unit (86.90/|t), as long as the narrowest phone has room for it.
 */
const NAME_GOES_ON = /(?:\p{Script=Latin}[\p{L}\d.&'’-]* |[\p{Script=Latin}\d][/-])$/u;
const LATIN_START = /^\p{Script=Latin}/u;
const NAME_EM = 10;
/** Roughly how wide it is set, in characters of Chinese. */
const width = (text: string): number =>
  [...text].reduce((sum, char) => sum + (/[\p{Script=Han}（）《》“”，：、]/u.test(char) ? 1 : /\p{Lu}/u.test(char) ? 0.7 : char === " " ? 0.25 : 0.56), 0);

/** Words the dictionary lacks and splits: a metal's mine, a comparison, a currency, a name, what laws are full of. */
const WHOLE = new RegExp(
  [
    "[铜金银铁锂镍钴锌铅锡钨锰铬钼铝铀煤铂钯锑]矿",
    "[快慢高低早晚优大小多少强弱]于",
    "每[个家份座处项]|年底前|上一年|没停工|单独占|汇进来|出矿口",
    "[新老旧](?:标准|办法|程序|规程|细则|电源|矿山|铁路)",
    "非煤矿山?|征求意见|不动产权证书",
    "兰特|比索|宁德时代|何塞玛丽亚|维库尼亚|奥拉罗斯|菲尼克斯",
  ].join("|"),
  "g",
);
function wordsOf(title: string): Array<{ segment: string; isWordLike: boolean }> {
  const whole = [...title.matchAll(WHOLE)].map((match) => ({ from: match.index, to: match.index + match[0].length }));
  const words: Array<{ segment: string; isWordLike: boolean }> = [];
  for (const { segment, index, isWordLike = false } of WORDS.segment(title)) {
    const last = words.at(-1);
    if (last && whole.some(({ from, to }) => index > from && index < to)) last.segment += segment;
    else words.push({ segment, isWordLike });
  }
  return words;
}

/** The headline in pieces that stay whole; joined, they are the headline exactly. */
export function headlineParts(title: string): string[] {
  const parts: string[] = [];
  for (const { segment, isWordLike } of wordsOf(title)) {
    const last = parts.at(-1);
    const single = ONE_HAN.test(segment);
    const stays =
      last !== undefined &&
      (OPENING.test(last) ||
        (!OPENING.test(segment) && (!isWordLike || ONE_HAN.test(last))) ||
        (HAN_START.test(segment) && FIGURE.test(last)) ||
        (single && LETTER_END.test(last) && last.length < PIECE && (segment === "元" || !/^\d/.test(last))) ||
        (LATIN_START.test(segment) && NAME_GOES_ON.test(last) && width(last + segment) < NAME_EM));
    if (stays) parts[parts.length - 1] = last + segment;
    else parts.push(segment);
  }
  return parts;
}
