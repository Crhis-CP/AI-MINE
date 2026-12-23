/**
 * Whether two readings differ at a place because a letter was misread (TASK-1062). Pure. Lines the two have in other
 * words can be one line read twice, or two lines of which each reading left one out. A difference is put down to the
 * recognition only where the letters look alike and do not make another word, and "no" and what else turns a clause
 * round never is. In a long paragraph, for which no other one can stand, a near miss will do.
 */
import { looksLike } from "./lookalikes.ts";
import { type Sign, written } from "./signs.ts";

/** Signs of a reading in a row, without the last one. */
export type Stretch = { from: number; to: number };
/** Whether both readings of a file have a word somewhere: what is made of such words is no slip. */
export type Vocabulary = (word: string) => boolean;

const words = (list: string) => new Set(list.split(/\s+/u));
/** Words that turn a clause round, however few their letters. */
const TELLING = words(
  "no ni sin nunca jamas tampoco salvo excepto solo solamente unicamente y o u e podra podran puede pueden debera deberan debe deben prohibido prohibida obligatorio obligatoria" +
    " not nor never without unless except only and or may must shall" +
    " 不 未 无 非 禁 勿 否 可 应 须 必 除 仅 只 免 上 下 左 右 内 外 前 后 买 卖 增 减 升 降 高 低 始 终",
);
/** Words that say nothing of their own. */
const FILLING = words(
  "el la lo los las al del de en un una unos unas se su sus le les que a por para the an of to in on at by for its is are as that this 的 之 了 地",
);
/** Words of mining and its law that another one is only a letter or two away from, or that the dictionary of the program lacks. */
const TERMS = words(
  "exploracion explotacion prospeccion exportacion importacion interior inferior superior anterior posterior radio rodio cesio cerio" +
    " 探矿 选矿 尾矿 原矿 精矿 金矿 银矿 铜矿 铁矿 锌矿 镍矿 钴矿 锂矿 铀矿 钨矿 钼矿 锰矿 钒矿 钛矿 磷矿 硼矿 钾盐 盐湖 矿种 矿体 矿脉 矿渣 矿长 废石 废渣 产能" +
    " 出让 受让 转租 发包 分包 外包 续期 注销 暂扣 收储 征地 压覆 复垦 闭坑 闭矿 整改 预案 详查 预查 边坡 坝体 坝高 库容 排洪 冒顶 排污 减排 低碳 限值 阈值 监理 监控 管控 督查" +
    " 汇交 汇总 填报 报送 举报 批复 印发 送审 送达 签收 听证 复议 会商 牵头 办结 补正 出具 确需 证照 资质 持证 特种 台账 馆藏 权属 界桩 涉密 解密 在线 离线 联网" +
    " 免征 减征 缓缴 补缴 退税 返还 结转 摊销 质押 债权 保函 注资 增资 减资 参股 国资 内资 有偿 费率 从轻 从重 附则 分则 罚则 细则 导则 通则" +
    " 省级 市级 县级 地级 甲方 乙方 丙方 甲类 乙类 丙类 甲级 乙级 丙级 上年 下年 上月 下月 本年 本月 次年 首期 用海 用林 用草 环评 能评 安评",
);
/** Characters that are a word where nothing or another one of them stands before: what a row of a table is about, and how things are counted. */
const ALONE = new Set(
  "金银铜铁锡铝铅锌镍钴锂铀钍钨钼锰铬钒钛铂钯铑铱钌锑铋汞镁钾钠钙锶钡铯铷铍锆铪铌钽镓锗铟铊镉硒碲铼钪钇镧铈镨钕钐铕钆铽镝钬铒铥镱镥硫磷硼溴碘砷氟氯钢煤甲乙丙丁戊己庚辛壬癸东西南北",
);

const isHan = (sign: Sign | undefined) => sign?.weight === 2 && !sign.number;
/** Letters of one word stand together, and so do characters without punctuation between them. */
const together = (x: Sign | undefined, y: Sign | undefined) => !!x && !!y && x.block === y.block && x.to === y.from && !x.number && !y.number;
export const oneWord = (x: Sign | undefined, y: Sign | undefined) => together(x, y) && x!.weight === 1 && y!.weight === 1;
/** A stretch with the words it cuts in two made whole. */
export function inWords(signs: readonly Sign[], { from, to }: Stretch): Stretch {
  while (oneWord(signs[from - 1], signs[from])) from--;
  while (oneWord(signs[to - 1], signs[to])) to++;
  return { from, to };
}
/** The words of a stretch: letters as they stand together, a Chinese character for itself. */
function wordsOf(signs: readonly Sign[], { from, to }: Stretch): Stretch[] {
  const out: Stretch[] = [];
  for (let start = from, end = from; start < to; start = end) {
    end = start + 1;
    while (end < to && oneWord(signs[end - 1], signs[end])) end++;
    out.push({ from: start, to: end });
  }
  return out;
}
const textOf = (signs: readonly Sign[], { from, to }: Stretch) =>
  signs
    .slice(from, to)
    .map((sign) => sign.letters ?? sign.is)
    .join("");
/** The words of a stretch that can turn a clause round. */
export const tellingOf = (signs: readonly Sign[], stretch: Stretch): string[] =>
  wordsOf(signs, inWords(signs, stretch))
    .map((word) => textOf(signs, word))
    .filter((word) => TELLING.has(word));

/** Letters a recognition takes for one another are one letter here. */
const SHAPES: Record<string, string> = Object.fromEntries(
  ["oaec0", "litj1", "nurh", "gq", "s5"].flatMap((shape) => [...shape].map((letter) => [letter, shape[0]!])),
);
const shapeOf = (word: string) =>
  word
    .replaceAll("rn", "m")
    .replaceAll("cl", "d")
    .replace(/./gu, (letter) => SHAPES[letter] ?? letter);
/** Where two words part, and how many letters differ from there on, their common end left out. */
function parting(one: string, other: string): { at: number; letters: number } {
  const shorter = Math.min(one.length, other.length);
  let at = 0,
    end = 0;
  while (at < shorter && one[at] === other[at]) at++;
  while (end < shorter - at && one.at(-1 - end) === other.at(-1 - end)) end++;
  return { at, letters: Math.max(one.length, other.length) - at - end };
}

const dictionary = new Intl.Segmenter("zh", { granularity: "word" });
/** Whether a character stands in a word: the characters around it are divided by the dictionary, "淮" in "批淮" stands alone. */
function inAWord(signs: readonly Sign[], at: number): boolean {
  let from = at,
    to = at + 1;
  while (at - from < 6 && isHan(signs[from - 1]) && together(signs[from - 1], signs[from])) from--;
  while (to - at < 7 && isHan(signs[to]) && together(signs[to - 1], signs[to])) to++;
  const run = written(signs.slice(from, to)),
    place = at - from;
  let first = place;
  while (ALONE.has(run[first]!) && first >= 0) first--;
  return (
    first < 0 ||
    (dictionary.segment(run).containing(place)?.segment.length ?? 0) > 1 ||
    TERMS.has(run.slice(place - 1, place + 1)) ||
    TERMS.has(run.slice(place, place + 2))
  );
}

const ENDING = /^(?:[ao]?s?|es?|n)$/u;
/** Whether two Latin words are one, misread by one of the readings. */
function sameLetters(a: string, b: string, known: Vocabulary, sure: boolean): boolean {
  const [one, other] = [a, b].map((word) => known(word) || TERMS.has(word) || TELLING.has(word) || FILLING.has(word)),
    { at, letters } = parting(a, b),
    shorter = Math.min(a.length, b.length);
  // "Argentina" for "argentino", "titular" for "titulares": the ending of a word makes no other clause of it.
  if (at >= 5 && [a, b].every((word) => ENDING.test(word.slice(at)))) return true;
  // A letter alone is a label, "Clase A", or a word that turns a clause round, "y" and "o".
  if (a.length === 1 && b.length === 1) return false;
  const alike = shapeOf(a) === shapeOf(b);
  if (one && other) return alike && FILLING.has(a) !== FILLING.has(b) && !TELLING.has(a) && !TELLING.has(b);
  // What only one of the readings has for a word is none, if it is this near to a word that both have.
  if (one !== other && (alike || (at >= 1 && letters <= (shorter >= 8 ? 2 : 1) && shorter > 3))) return true;
  if (one !== other && Math.max(a.length, b.length) <= 3) return [a, b].some((word) => FILLING.has(word));
  if (alike) return shorter > (sure ? 1 : 3);
  // A long word with one letter more or less is no other word, unless it begins otherwise: "in-", "des-", "ex-".
  return (shorter >= 8 && letters <= 1 && at >= 3) || (sure && shorter >= 4 && letters <= (shorter >= 8 ? 2 : 1));
}

/**
 * Whether what the one reading has at a place is what the other one has there, misread. Both may be empty: then the
 * other one has words more. `sure`: the two stand in one long paragraph that both readings have.
 */
export function misread(own: readonly Sign[], one: Stretch, theirs: readonly Sign[], two: Stretch, known: Vocabulary, sure = false): boolean {
  const [x, y] = [inWords(own, one), inWords(theirs, two)],
    [mine, others] = [wordsOf(own, x), wordsOf(theirs, y)];
  if (textOf(own, x) === textOf(theirs, y)) return true;
  if (!mine.length || !others.length)
    return [...mine.map((word) => textOf(own, word)), ...others.map((word) => textOf(theirs, word))].every((word) => FILLING.has(word));
  if (mine.length !== others.length) {
    // One word there and two here: "enlos" for "en los", "treinto y uno" for the number treinta y uno.
    const [one, other] = [textOf(own, x), textOf(theirs, y)];
    return (
      shapeOf(one) === shapeOf(other) && tellingOf(own, x).every((word) => other.includes(word)) && tellingOf(theirs, y).every((word) => one.includes(word))
    );
  }
  return mine.every((word, k) => {
    const [a, b] = [textOf(own, word), textOf(theirs, others[k]!)];
    if (a === b) return true;
    if ([a, b].some((form) => TELLING.has(form) && form.length <= 3)) return false;
    if (FILLING.has(a) && FILLING.has(b)) return true;
    if (!isHan(own[word.from]) && !isHan(theirs[others[k]!.from])) return sameLetters(a, b, known, sure);
    const [first, second] = [inAWord(own, word.from), inAWord(theirs, others[k]!.from)];
    return a.length === 1 && b.length === 1 && !(first && second) && (first !== second || looksLike(a, b));
  });
}
