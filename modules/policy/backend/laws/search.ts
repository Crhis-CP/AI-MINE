/**
 * 搜一条规定或一份文件：空格隔开的每个词都要对上。中文长词整个对不上时看两字片段，对上一半也算
 * （搜“采矿权续期”能找到“矿业权什么时候申请续期”），分数低一些。西语不分重音和大小写，中文和字母数字挨着也分开看。
 */
export const foldLaw = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, " ")
    .replace(/(?<=\p{Script=Han})(?=[a-z\d])|(?<=[a-z\d])(?=\p{Script=Han})/gu, " ")
    .trim();

/** 在第一栏对上是 1，第二栏 1/2，第三栏 1/3；哪栏都没有是 0。 */
function weigh(fields: readonly string[], part: string): number {
  const at = (hit: (field: string) => boolean) => 1 / (fields.findIndex(hit) + 1 || Number.POSITIVE_INFINITY);
  if (!/^\d/.test(part)) return at((field) => field.includes(part));
  // 数字要从头对上：找“7”不会碰到“2027”；打到一半的“136”先找到“1366”，分数低一些。
  return Math.max(
    at((field) => ` ${field} `.includes(` ${part} `)),
    at((field) => ` ${field}`.includes(` ${part}`)) * 0.6,
  );
}

/** 问句里的虚词：整句对不上、拆开看的时候不算数。 */
const FILLER = /怎么办|怎么|怎样|如何|什么时候|什么|多少钱|多少|多久|哪些|哪里|能不能|要不要|[吗呢的了]/gu;

function wordScore(fields: readonly string[], word: string): number {
  const whole = weigh(fields, word);
  if (!/^\p{Script=Han}{3,}$/u.test(word)) return whole;
  const pairs = word.split(FILLER).flatMap((part) => Array.from({ length: Math.max(part.length - 1, 0) }, (_, i) => weigh(fields, part.slice(i, i + 2))));
  const hit = pairs.filter(Boolean).length / pairs.length;
  return Math.max(whole, hit >= 0.5 ? (pairs.reduce((sum, part) => sum + part, 0) / pairs.length) * 0.8 : 0);
}

/** 文号怎么写都一样：“第1366/2026号总统令”“总统令 1366/2026号”，数字前后的“第”和“号”不算数。 */
const plainNumbers = (query: string) => query.replace(/第\s*(?=\d)/gu, " ").replace(/(?<=\d)\s*号/gu, " ");

/** 0 是没对上；fields 越靠前越要紧，已经用 foldLaw 收拾过。 */
export function lawScore(fields: readonly string[], query: string): number {
  const words = foldLaw(plainNumbers(query)).split(" ").filter(Boolean);
  const scores = words.map((word) => wordScore(fields, word));
  return scores.length && scores.every(Boolean) ? scores.reduce((sum, score) => sum + score, 0) / scores.length : 0;
}
