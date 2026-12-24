/**
 * A Chinese text, one of ours or an original, cut into rows (TASK-1064): each a number with what it is of and what it
 * stands under, “从业人员100人以上的，配备2人”. Pure. The rows of two texts can then be held against each other, to see
 * whether a number was given to the thing beside its own.
 */
import { type Amount, amountsIn } from "../../core/amounts.ts";

/** A number with what it counts: a unit, a counter such as “人” or “次”, or “每” for how often. `side`: it bounds that from below, “>”, or from above. */
export type Count = Omit<Amount, "unit"> & { unit: string; side: ">" | "<" | "" };
/** Words are kept as signs two by two; the numbers a row stands under are words of it too, as “100人” and “100人>”. */
export type Row = {
  amounts: Count[];
  all: Set<string>;
  /** What the number is of: the words before it and the condition it stands under. */
  label: Set<string>;
  /** Each clause with numbers of one kind, the words that surely belong to these, and those right before them. */
  clauses: { amounts: Count[]; near: string[]; before: string[] }[];
};

/** What any number may have beside it and tells nobody whose it is; behind a blank, what it counts. */
const BESIDE =
    /不?[超低高多少大小早晚][于过]|不[到足]|不[得能]|至[少多]|最[少多低高长短大小]|[以之][上下内前后]|之[日间]|大约|分别|依次|每(?:平方公里|平方千米|平方米|立方米|公顷|公里|千米|[米吨亩])?|应当|应(?=[在按于自为由])|必须|需?要|(?<!许)可以?|按照?|进行|是否|有关|[的和与或及等并且对将其该]|(?<=\s)(?:个?(?:工作)?日|天|个?[周月年]|亿|万|元|比索|美元|平方公里|公顷|公里|千米|[米吨名人位次个])/gu,
  /** Names of one sign, which two by two would be lost: “锂、铷、铯”. */
  METAL = /(?<![资奖罚证基现约押定租利违本薪])金(?![属额融])|银(?!行)|铁(?!路)|[铜锡铅锌钨钼镍钴锂铷铯锰铬钒钛铝铀钾磷煤锑汞锶铍铌钽锆]/gu;
const pairsOf = (words: string): string[] => [
  ...(words.match(METAL) ?? []),
  ...words
    .replace(BESIDE, " ")
    .split(/[^\p{L}]+/u)
    .flatMap((run) => {
      const signs = [...run];
      return signs.slice(1).map((sign, at) => signs[at]! + sign);
    }),
];

const MONTHS: Readonly<Record<string, number>> = { year: 12, month: 1, 年: 12, 季: 3, 月: 1 },
  DAYS: Readonly<Record<string, number>> = { week: 7, day: 1, 周: 7, 星: 7, 日: 1, 天: 1 },
  /** How often something is done: in months where that can be said, or in days. */
  often = (unit: string, times: number) => (unit in MONTHS ? String(times * MONTHS[unit]!) : unit in DAYS ? `${times * DAYS[unit]!}天` : null),
  EVERY = /每(?:[一1]?个?|个)(?<unit>(?:勘查|会计|自然|日历|财政)?年|季度?|月|周|星期|[日天])/gu,
  EVERY_SO_MANY = /每(?:隔|间隔)?\s*$/u,
  /** “从 60 个工作日减到 30 个” */
  LEFT_OUT = /^\s*个(?!\s*\p{Script=Han})/u,
  WITH_A_COUNTER = /^(?:workday|month|week|hour)$/u;
const DIGITS = "一二三四五六七八九",
  /** “两名”, “三个”; one of a thing is no number unless it is told as a bound. */
  A_FEW =
    /(?<![第同每某任另前后几十百千万\d])(?:[二两三四五六七八九]|(?<=(?:至少|不少于|最少|只|仅|至多|最多|不超过|配备?|设置?)[^，。；]{0,4})一)(?=[名位人个台套座处口家户次](?!月|工作日|小时|星期|季|百分点))/gu,
  /** “第二次”, “首次”, “二等”: which of them. */
  RANK = /第\s*(?<nth>[一二三四五六七八九十\d]+)|首(?=[次年期批])|初(?=次)|(?<grade>[一二三四五六七八九十\d]+)\s*(?<of>[等级类档])(?!于)/gu;
const SIDE_BEHIND = /^[^，,。；;、\d]{0,6}?[以之](?<side>[上下内])/u,
  /** “不超过”, “不得低于”: a no turns the side round. */
  SIDE_BEFORE =
    /(?<no>不(?:得|应|能|宜|可)?)?(?:(?<less>[低小少]于|不足|不到|未满|[最至]多|最[高长大])|(?<more>超过|超|[高大多]于|[最至]少|最低|达到?|满))\s*$/u;
function sideOf(words: string, { from, to }: Pick<Count, "from" | "to">): Count["side"] {
  const behind = words.slice(to).match(SIDE_BEHIND)?.groups?.side;
  if (behind) return behind === "上" ? ">" : "<";
  const before = words.slice(0, from).match(SIDE_BEFORE)?.groups;
  return before ? (!before.less === !before.no ? ">" : "<") : "";
}
/** What a number counts, by the sign behind it: “名”, “位” and “个人” are people. */
const counterIn = (behind: string): string | null => {
  const sign = behind.match(/^\s*[多余]?\s*(?<sign>个人|\p{Script=Han})/u)?.groups?.sign;
  return sign ? (/[名位人]/u.test(sign) ? "人" : sign) : null;
};

/** A stretch of the text with blanks for its numbers, and these. */
type Piece = { from: number; words: string; amounts: Count[]; ranks: { from: number; token: string }[] };
function numbered(text: string): Piece {
  const all = amountsIn(text, { counted: true });
  // “30、20、10 年” are three of years.
  for (const [at, one] of [...all.entries()].reverse())
    if (one.unit === null && /^\s*[、，,和或到至~～—–-]\s*$/u.test(text.slice(one.to, all[at + 1]?.from ?? one.to))) one.unit = all[at + 1]!.unit;
  const found: Omit<Count, "side">[] = [];
  for (const { unit, ...one } of all) {
    const before = text.slice(0, one.from),
      behind = text.slice(one.to),
      last = found.at(-1)?.unit;
    // “第 2 年” and “3 级” say which, not how many.
    if (unit === "ref" || /第\s*$/u.test(before) || (!unit && /^\s*[等级类档]/u.test(behind))) continue;
    const every = unit && EVERY_SO_MANY.test(before) ? often(unit, Number(one.values[0])) : null;
    if (every) found.push({ ...one, values: [every], unit: "每" });
    else if (unit === "year") found.push({ ...one, values: one.values.map((value) => String(Number(value) * 12)), unit: "month" });
    else {
      const counts = unit ?? (last && WITH_A_COUNTER.test(last) && LEFT_OUT.test(behind) ? last : counterIn(behind));
      if (counts) found.push({ ...one, unit: counts });
    }
  }
  for (const { index, 0: words, groups } of text.matchAll(EVERY)) {
    const unit = groups!.unit!.endsWith("年") ? "年" : groups!.unit![0]!;
    found.push({ from: index, to: index + words.length, values: [often(unit, 1)!], unit: "每" });
  }
  for (const { index, 0: sign } of text.matchAll(A_FEW))
    if (!all.some(({ from, to }) => index >= from && index < to))
      found.push({ from: index, to: index + 1, values: [String(sign === "两" ? 2 : DIGITS.indexOf(sign) + 1)], unit: counterIn(text.slice(index + 1))! });
  const words = [...all, ...found].reduce((blank, { from, to }) => blank.slice(0, from) + " ".repeat(to - from) + blank.slice(to), text);
  return {
    from: 0,
    words,
    amounts: found.sort((a, b) => a.from - b.from).map((one) => ({ ...one, side: sideOf(words, one) })),
    ranks: [...text.matchAll(RANK)].map(({ index, groups }) => {
      const nth = groups!.nth ?? groups!.grade ?? "一";
      return { from: index, token: `第${DIGITS.includes(nth) ? DIGITS.indexOf(nth) + 1 : nth}${groups!.of ?? ""}` };
    }),
  };
}
const tokensOf = (amounts: readonly Count[]): string[] =>
    amounts.flatMap(({ values, unit, side }) => values.flatMap((value) => (side ? [value + unit, value + unit + side] : [value + unit]))),
  ranksOf = ({ ranks }: Piece) => ranks.map(({ token }) => token),
  alike = (some: readonly Count[], others: readonly Count[]) => some.some(({ unit }) => others.some((one) => one.unit === unit)),
  unitsOf = (amounts: readonly Count[]) => [...new Set(amounts.map(({ unit }) => unit))];

/** What stands between these signs, each piece with its numbers. */
function cut({ from: start, words, amounts, ranks }: Piece, signs: RegExp): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const piece of words.split(signs)) {
    const from = start + words.indexOf(piece, at),
      here = <T extends { from: number }>(some: T[]) => some.filter((one) => one.from >= from && one.from < from + piece.length);
    if (piece) out.push({ from, words: piece, amounts: here(amounts), ranks: here(ranks) });
    at = from - start + piece.length;
  }
  return out;
}
const LISTED = /、|和|以及|及|与|或/u,
  IN_ORDER = /分别|依次|各自|各为/u;
/** “大型、中型矿山分别为 1.5%、1%”: which is whose stands in the order alone. */
function inOrder(clause: Piece): Piece[] {
  const at = clause.words.search(IN_ORDER),
    things = cut({ ...clause, words: clause.words.slice(0, at) }, LISTED),
    numbers = cut({ ...clause, from: clause.from + at, words: clause.words.slice(at) }, LISTED);
  if (things.length < 2 || things.length !== numbers.length || things.some(({ amounts }) => amounts.length) || numbers.some(({ amounts }) => !amounts.length))
    return [clause];
  // “大型、中型矿山”: what stands behind the last one's own is said of all.
  const names = things.map(({ words }) => words.trim()),
    last = names.pop()!,
    own = names.at(-1)!.length;
  return numbers.map((piece, n) => ({ ...piece, words: `${names[n] ?? last.slice(0, own)} ${last.slice(Math.max(0, own - 1))} ${piece.words}` }));
}
/** “大型矿山 1.5%、中型矿山 1%”, where each has words of its own. */
function itemsOf(clause: Piece): Piece[] {
  if (IN_ORDER.test(clause.words)) return inOrder(clause);
  const items: Piece[] = [];
  let before = "";
  for (const { words, amounts, ...piece } of cut(clause, LISTED)) {
    if (amounts.length) items.push({ ...piece, words: `${before} ${words}`, amounts });
    before = amounts.length ? "" : `${before} ${words}`;
  }
  const apart = items.length > 1 && items.every(({ words, amounts }, at) => pairsOf(words).length > 1 && (!at || alike(amounts, items[at - 1]!.amounts)));
  return apart ? items : [clause];
}

const CONDITION = /(?:的|(?<![学小工课及同临平])时|者)\s*$/u,
  A_KIND_OF = /的\s*[^，。；的]{1,10}$/u,
  LAYS_DOWN = "[处罚缴交收付按给补奖配设每由经要须做]|提取|安排|不得|应当?|必须|可以|不[低少超]|[最至][长高低短多少]|进行|开展|编制|报送",
  A_RULE = new RegExp(LAYS_DOWN, "u"),
  BEGINS_AS_RULE = new RegExp(`^\\s*(?:$|${LAYS_DOWN})`, "u");
/** “从业人员100人以上的”, “从业人员100到300人的矿山”: the `next` clause stands under it. “不产矿的 6.25%” ends with its number and is none. */
function isCondition({ words, from, amounts }: Piece, next?: Piece): boolean {
  const behind = words.slice((amounts.at(-1)?.to ?? from) - from);
  if (CONDITION.test(behind)) return true;
  return A_KIND_OF.test(behind) && !A_RULE.test(words) && (!next || !alike(amounts, next.amounts) || BEGINS_AS_RULE.test(next.words));
}

/** The numbers of a clause, each kind with what surely belongs to it: the words between the signs of a list, and what it stands under. */
function clausesOf(clause: Piece, above: readonly string[]): Row["clauses"] {
  // “最长 30、20、10 年” is one list of numbers, with words of its own in none.
  const parts = cut(clause, /、/u),
    apart = parts.every(({ words, amounts }) => !amounts.length || pairsOf(words).length > 0);
  return (apart ? parts : [clause]).flatMap((part) => {
    const words = pairsOf(part.words);
    return unitsOf(part.amounts).map((unit) => {
      const amounts = part.amounts.filter((one) => one.unit === unit),
        // How often is left out where it goes without saying.
        others = clause.amounts.filter((one) => ![unit, "每", "次"].includes(one.unit));
      return {
        amounts,
        before: pairsOf(part.words.slice(0, amounts[0]!.from - part.from)),
        near: [...new Set([...above, ...(words.length > 1 ? words : pairsOf(clause.words)), ...ranksOf(part), ...tokensOf(others)])],
      };
    });
  });
}

/** What stands before the first number of a clause, before its last with the numbers of other kinds, and behind that. */
type Frame = { lead: string[]; before: string[]; behind: string[] };
function framed({ words, from, amounts }: Piece): Frame {
  const last = amounts.at(-1)!;
  return {
    lead: pairsOf(words.slice(0, amounts[0]!.from - from)),
    before: [...pairsOf(words.slice(0, last.from - from)), ...tokensOf(amounts.filter(({ unit }) => unit !== last.unit))],
    behind: pairsOf(` ${words.slice(last.to - from)}`),
  };
}
const addTo = (words: Set<string>, more: readonly string[]) => {
  for (const word of more) words.add(word);
};
/** What a sentence says number by number. `frame`: that of the row before, for one that begins or ends with its number. */
function rowsOf(sentence: Piece, frame: Frame): Row[] {
  const pieces = cut(sentence, /[，,]/u).flatMap(itemsOf),
    rows: Row[] = [],
    head: string[] = [];
  let between: string[] = [],
    under: Piece[] = [];
  for (const [at, piece] of pieces.entries()) {
    const { amounts } = piece,
      own = [...pairsOf(piece.words), ...ranksOf(piece)],
      last = rows.at(-1);
    if (!amounts.length) {
      (last ? between : head).push(...own);
      under = isCondition(piece) ? [...under, piece] : [];
      continue;
    }
    // What stands between two numbers may belong to either.
    if (last) addTo(last.all, between);
    const next = pieces.slice(at + 1).find((one) => one.amounts.length);
    if (next && isCondition(piece, next)) {
      under = [...under, piece];
      continue;
    }
    const bounds = under.filter((one) => one.amounts.length),
      above = under.flatMap((one) => [...pairsOf(one.words), ...ranksOf(one), ...tokensOf(one.amounts)]),
      clauses = [...bounds.flatMap((one) => clausesOf(one, [])), ...clausesOf(piece, [...(last ? [] : head), ...above])],
      first = framed(bounds[0] ?? piece),
      { behind } = framed(piece),
      words = [...above, ...own, ...tokensOf(amounts)];
    if (!last || under.length || alike(amounts, last.amounts)) {
      // “浓度达到 1% 时停止作业，达到 1.5% 时撤出人员”: what the second is of stands before the first.
      const goesOn = first.lead.length < frame.lead.length && first.lead.every((word, n) => word === frame.lead.at(n - first.lead.length)),
        carried = !first.lead.length ? frame.before : goesOn ? frame.lead : [];
      rows.push({
        amounts: [...bounds.flatMap((one) => one.amounts), ...amounts],
        all: new Set([...carried, ...(behind.length ? [] : frame.behind), ...head, ...between, ...words]),
        label: new Set([...above, ...framed(piece).lead]),
        clauses,
      });
    } else {
      last.amounts.push(...amounts);
      last.clauses.push(...clauses);
      addTo(last.all, words);
    }
    if (first.before.length) [frame.lead, frame.before] = [first.lead, first.before];
    if (behind.length) frame.behind = behind;
    between = [];
    under = [];
  }
  const last = rows.at(-1),
    ends = pieces.findLast(({ amounts }) => amounts.length);
  if (last) addTo(last.all, between);
  // “停产 6 个月以上，要经省级验收”: what a sentence ends with is laid down for its last number where that says nothing itself.
  if (last && ends && !framed(ends).behind.length) last.clauses.at(-1)!.near.push(...between);
  return rows;
}

/** “有下列行为之一的，处……；情节严重的，处……：”: the list below is of all that is said from there on. */
const BELOW = /下列|以下(?!的?(?:罚款|有期))|如下/u;
const MARK = /^\s*(?:(?<han>[（(][一二三四五六七八九十]{1,3}[）)])|(?<figure>\d{1,2}[.．、])|(?<bracket>[（(]\d{1,2}[）)])|(?<ring>[①-⑳]))/u;
/** The rows of a whole text; the words that lead a list belong to each of its items, and an item without a number to those of these words. */
export function rowsIn(text: string): Row[] {
  const out: Row[] = [],
    nothing = (): Frame => ({ lead: [], before: [], behind: [] });
  type Part = { mark: string | null; pairs: string[]; rows: Row[] };
  let leads: Part[] = [],
    run: (Part & { words: string })[] = [],
    /** What a paragraph begins with, before any number: “探矿权占用费逐年缴纳。” */
    topic: string[] = [],
    frame = nothing();
  for (const sentence of cut(numbered(text), /(?<=[：:])|[。；;\n]/u)) {
    const mark = Object.entries(text.slice(sentence.from).match(MARK)?.groups ?? {}).find(([, sign]) => sign)?.[0] ?? null,
      above = leads.findIndex((lead) => lead.mark === mark),
      sign = text[sentence.from - 1] ?? "\n";
    // “……如下：大型的，最长为30年；小型的，最长为10年” is one sentence.
    if (!mark && !/[：:；;]/u.test(sign)) leads = [];
    else if (mark && above >= 0) leads = leads.slice(0, above);
    // A line of its own begins anew.
    if (sign === "\n" && !mark) frame = nothing();
    if (sign === "\n") topic = [];
    const rows = rowsOf(sentence, frame),
      pairs = pairsOf(sentence.words);
    run = [...(!mark && /[；;]/u.test(sign) ? run : []), { mark, pairs, rows, words: sentence.words }];
    if (rows.length) for (const { all } of rows) addTo(all, topic);
    else if (!mark) topic.push(...pairs);
    for (const lead of leads) {
      for (const { all } of rows) addTo(all, lead.pairs);
      if (!rows.length) for (const { all } of lead.rows) addTo(all, pairs);
    }
    if (/[：:]$/u.test(sentence.words)) {
      const all = run.slice(run.findIndex(({ words }) => BELOW.test(words)));
      leads.push({ mark: run[0]!.mark, pairs: all.flatMap((one) => one.pairs), rows: all.flatMap((one) => one.rows) });
    }
    out.push(...rows);
  }
  return out;
}
/** A statement as one sentence: the name of a rule with what it says, and of a duty who and when and what else. */
export const asOne = (statement: string, duty = false) => statement.replace(duty ? /[；：](?=.)/gu : /：(?=.)/gu, "，");
