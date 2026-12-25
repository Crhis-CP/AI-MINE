/**
 * 法规底账的两道核对，测试和 scripts/laws-check.ts 共用：
 * 1. 中文里的每个数、每个日子，都能在这一条自己的官方引文里找到；
 * 2. 引文逐字出现在官方原文里。
 * 站点运行时不用这个文件。
 */
import { LAW_FIRST_BATCH, type LawChange, type LawDocument, type LawFile, type LawSet } from "./index.ts";

const CN_DIGITS: Record<string, number> = { 〇: 0, "○": 0, 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000 };

/** 三百二十 → 320；二〇二六 → 2026；认不出来给 null。 */
export function chineseNumber(text: string): number | null {
  const chars = [...text];
  if (!chars.length) return null;
  if (!chars.some((c) => c in CN_UNITS || c === "万" || c === "亿")) {
    const digits = chars.map((c) => CN_DIGITS[c]);
    return digits.every((d) => d !== undefined) ? Number(digits.join("")) : null;
  }
  let total = 0;
  let section = 0;
  let digit = 0;
  for (const c of chars) {
    if (c in CN_DIGITS) digit = CN_DIGITS[c]!;
    else if (c in CN_UNITS) {
      section += (digit || 1) * CN_UNITS[c]!;
      digit = 0;
    } else if (c === "万" || c === "亿") {
      total = (total + section + digit) * (c === "万" ? 1e4 : 1e8);
      section = digit = 0;
    } else return null;
  }
  return total + section + digit;
}

const ES_WORDS: Record<string, number> = {
  un: 1,
  uno: 1,
  una: 1,
  primer: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
  once: 11,
  doce: 12,
  trece: 13,
  catorce: 14,
  quince: 15,
  dieciséis: 16,
  diecisiete: 17,
  dieciocho: 18,
  diecinueve: 19,
  veinte: 20,
  veinticinco: 25,
  treinta: 30,
  cuarenta: 40,
  cincuenta: 50,
  sesenta: 60,
  setenta: 70,
  ochenta: 80,
  noventa: 90,
  cien: 100,
  ciento: 100,
  doscientos: 200,
  doscientas: 200,
  trescientos: 300,
  trescientas: 300,
  cuatrocientos: 400,
  cuatrocientas: 400,
  quinientos: 500,
  quinientas: 500,
  seiscientos: 600,
  setecientos: 700,
  ochocientos: 800,
  novecientos: 900,
  mil: 1000,
}; // prettier-ignore
const ES_MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];

interface DayParts {
  y: number | null;
  m: number;
  d: number | null;
}

/** 引文里出现的数：每个写法可能的读法都收（1.900 既是一千九百也是 1.9），只求“找得到”。 */
export function numbersInSource(original: string): Set<number> {
  const source = original.normalize("NFKC");
  const found = new Set<number>();
  for (const [token] of source.matchAll(/\d[\d.,]*\d|\d/g)) {
    found.add(Number(token.replace(/[.,]/g, "")));
    const last = Math.max(token.lastIndexOf("."), token.lastIndexOf(","));
    if (last > 0) found.add(Number(`${token.slice(0, last).replace(/[.,]/g, "")}.${token.slice(last + 1)}`));
  }
  for (const [, digits, scale] of source.matchAll(/(\d[\d,]*(?:\.\d+)?)\s?(万亿|亿|万)/g)) {
    const times = scale === "万亿" ? 1e12 : scale === "亿" ? 1e8 : 1e4;
    found.add(Number((Number(digits!.replace(/,/g, "")) * times).toPrecision(15)));
  }
  for (const [token] of source.matchAll(/[〇○零一二两三四五六七八九十百千万亿]+/g)) {
    const value = chineseNumber(token);
    if (value !== null) found.add(value);
  }
  const words = source.toLowerCase();
  for (const [, tens, unit] of words.matchAll(/\b(treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa) y ([a-zé]+)/g))
    if (ES_WORDS[unit!]) found.add(ES_WORDS[tens!]! + ES_WORDS[unit!]!);
  for (const [word] of words.matchAll(/[a-záéíóú]+/g)) if (word in ES_WORDS) found.add(ES_WORDS[word]!);
  return found;
}

export function daysInSource(source: string): DayParts[] {
  const days: DayParts[] = [];
  const flat = source.normalize("NFKC").replace(/\s+/g, " ");
  const months = ES_MONTHS.join("|");
  for (const [, d, month, y] of flat.toLowerCase().matchAll(new RegExp(`(\\d{1,2})(?:[°ºo]|ro)?\\)? de (${months})(?: (?:de|del) (\\d{4}))?`, "g")))
    days.push({ y: y ? Number(y) : null, m: ES_MONTHS.indexOf(month!) + 1, d: Number(d) });
  for (const [, month, y] of flat.toLowerCase().matchAll(new RegExp(`(${months}) (?:de|del) (\\d{4})`, "g")))
    days.push({ y: Number(y), m: ES_MONTHS.indexOf(month!) + 1, d: null });
  for (const [, d, m, y] of flat.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/g))
    days.push({ y: Number(y!.length === 2 ? `20${y}` : y), m: Number(m), d: Number(d) });
  const cn = "[〇○零一二三四五六七八九十]+";
  const read = (value: string) => (/^\d+$/.test(value) ? Number(value) : (chineseNumber(value) ?? Number.NaN));
  for (const [, y, m, d] of flat.matchAll(new RegExp(`(?:(\\d{4}|${cn}) ?年 ?)?(\\d{1,2}|${cn}) ?月(?: ?(\\d{1,2}|${cn}) ?日)?`, "g")))
    days.push({ y: y ? read(y) : null, m: read(m!), d: d ? read(d) : null });
  return days;
}

interface Claim {
  raw: string;
  day?: DayParts;
  value?: number;
  /** 写成“33.1 亿”“约”时容许的舍入。 */
  slack?: number;
}

/** 去掉文号、条款号：那是出处，不是内容。 */
const contentOf = (text: string) =>
  text
    .replace(/\d+\/\d{4}/g, " ")
    .replace(/第\s?[\d.]+(?:\s?[、至到～-]\s?[\d.]+)*\s?(?:条|款|项|号|章|编|目)(?:之\d+)?/g, " ")
    .replace(/〔\d{4}〕\s?\d+\s?号/g, " ")
    .replace(/附件\s?\d+/g, " ");

/** 底账中文里的数和日子。 */
export function claimsIn(text: string): Claim[] {
  const claims: Claim[] = [];
  let rest = contentOf(text);
  rest = rest.replace(/(\d{4})年(?:(\d{1,2})月(?:(\d{1,2})日)?)?|(\d{1,2})月(\d{1,2})日/g, (raw, y, m, d, m2, d2) => {
    if (m || m2) claims.push({ raw, day: { y: y ? Number(y) : null, m: Number(m ?? m2), d: d || d2 ? Number(d ?? d2) : null } });
    else claims.push({ raw, value: Number(y) });
    return " ";
  });
  for (const m of rest.matchAll(/(约|近|超过)?\s*(\d[\d,]*(?:\.\d+)?)\s*(万亿|亿|万)?/g)) {
    const digits = m[2]!.replace(/,/g, "");
    const scale = m[3] === "万亿" ? 1e12 : m[3] === "亿" ? 1e8 : m[3] === "万" ? 1e4 : 1;
    const decimals = digits.split(".")[1]?.length ?? 0;
    const slack = m[1] || scale > 1 ? 0.5 * 10 ** -decimals * scale : 0;
    claims.push({ raw: m[0].trim(), value: Number((Number(digits) * scale).toPrecision(15)), slack });
  }
  return claims;
}

/** 底账里要写成阿拉伯数字的量：写成汉字就躲过了核对。 */
const SPELLED = /[二两三四五六七八九十百]+(?:年|个月|天|个工作日|倍|次|成|公顷|亩|美元|比索)/;

export interface Allowed {
  quotes: string;
  days: readonly string[];
  derived: Readonly<Record<string, string>>;
}

/** 中文里照这个写法写的每一处：前后不能还连着别的数。 */
const spotsOf = (figure: string) => new RegExp(`(?<![\\d.,])${figure.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\d|[.,]\\d)`, "gu");
const BARE = /^[\d.,]+$/;

/** 返回找不到出处的那些写法；空数组就是都有出处。 */
export function unsourced(text: string, allowed: Allowed): string[] {
  const numbers = numbersInSource(allowed.quotes);
  const days = [
    ...daysInSource(allowed.quotes),
    ...allowed.days.map((day) => ({ y: Number(day.slice(0, 4)), m: Number(day.slice(5, 7)), d: Number(day.slice(8, 10)) })),
  ];
  const missing: string[] = [];
  // derived 里连着单位写的（“2 年”），只管这样写的那几处；同一句里的“2 亿美元”照样要在引文里找到。
  const told = Object.keys(allowed.derived)
    .filter((key) => !BARE.test(key))
    .sort((a, b) => b.length - a.length)
    .reduce((rest, key) => rest.replace(spotsOf(key), " "), text);
  for (const claim of claimsIn(told)) {
    if (Object.keys(allowed.derived).some((key) => key === claim.raw || key.replace(/\s/g, "") === claim.raw.replace(/\s/g, ""))) continue;
    if (claim.day) {
      const { y, m, d } = claim.day;
      if (!days.some((day) => day.m === m && (y === null || day.y === null || day.y === y) && (d === null || day.d === d))) missing.push(claim.raw);
    } else {
      const value = claim.value!;
      const slack = claim.slack ?? 0;
      const years = days.some((day) => day.y === value);
      if (!years && ![...numbers].some((n) => (slack ? Math.abs(n - value) <= slack : Math.abs(n - value) < 1e-9))) missing.push(claim.raw);
    }
  }
  const spelled = text.match(SPELLED);
  if (spelled) missing.push(`${spelled[0]}（量要写成阿拉伯数字）`);
  return missing;
}

/** 比对引文用的写法：空白、引号、横线、度数符号的差别不算改字。 */
export function flatten(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\s\u00ad\u200b-\u200d\ufeff]+/g, "")
    .replace(/[“”„«»″]/g, '"')
    .replace(/[‘’´`′]/g, "'")
    .replace(/[‐-―−]/g, "-")
    .replace(/[º°˚]/g, "°")
    .toLowerCase();
}

/** 引文逐字出现在原文里；中间跳过的写“ … ”，前后两段按次序都要在。 */
export function quoted(original: string, quote: string): boolean {
  const text = flatten(original);
  let from = 0;
  for (const part of quote.split(/\s…\s/)) {
    const at = text.indexOf(flatten(part), from);
    if (at < 0) return false;
    from = at + 1;
  }
  return true;
}

/** 说条件、例外的词。 */
const CONDITION =
  /除外|另有|但是|^但|不适用|原则上|前提|经[^，。；]{0,20}(?:同意|论证|评估|批准|确认)|符合[^，。；]{2,30}的$|\b(?:salvo|excepto|except[uú]\w+|excepción|siempre que|siempre y cuando|en la medida|sin perjuicio|a condición|previ[ao]s?|no obstante|acreditando|únicamente|s[oó]lo)\b/i;
/** 另起一句，说的还是上一句的条件。 */
const GOES_ON = /^(?:但|前款|上述|sin perjuicio|no obstante|se except|quedan? except)/i;
/** 引文里写了，中文里也该有着落的：左边是原文的词，右边是中文里认得的说法。 */
const ALSO_SAID: readonly (readonly [RegExp, RegExp])[] = [
  [/除外|不适用|\b(?:salvo|excepto|except[uú]\w+|excepción)\b/i, /除|不[算用罚受管含包适]|例外|才|以外/],
  [/同意|\bconformidad previa\b/i, /同意/],
  [/论证/, /论证/],
  [/原则上/, /原则|一般/],
  [/\b(?:siempre que|siempre y cuando|en la medida|a condición)\b/i, /才|要|前提|的话|只|得|能|必须|证明|符合/],
];
/**
 * 条件和例外最容易漏在两处：引文停在半句，后半句的条件没引；引了，中文没提。把两种都列出来让人看一眼。
 * 只是提醒，不算错：和这一条无关的，看过就行。条件写在别的条文、别的文件里的，这里看不出来。
 */
export function conditionsToCheck(original: string, { quote, text }: { quote: string; text: string }): string[] {
  const sentences = original.replace(/\s+/g, " ").split(/(?<=。)|(?<=[.;]) (?=[A-ZÁÉÍÓÚ“"(])/u);
  let end = 0;
  const pieces = sentences.flatMap((sentence, at) =>
    sentence.split(/(?<=[，；：,;:])/u).map((words) => {
      const from = end;
      end += flatten(words).length;
      return { words: words.trim(), at, from, to: end };
    }),
  );
  const whole = flatten(original);
  let from = 0;
  const parts = quote.split(/\s…\s/).flatMap((part) => {
    const start = whole.indexOf(flatten(part), from);
    if (start < 0) return [];
    from = start + 1;
    return [{ from: start, to: start + flatten(part).length }];
  });
  const covered = (piece: { from: number; to: number }) =>
    parts.reduce((sum, part) => sum + Math.max(0, Math.min(piece.to, part.to) - Math.max(piece.from, part.from)), 0);
  const read = new Set(pieces.filter((piece) => covered(piece) > 0).map((piece) => piece.at));
  for (const at of [...read]) if (GOES_ON.test(sentences[at + 1]?.trim() ?? "")) read.add(at + 1);
  return [
    ...pieces
      .filter((piece) => read.has(piece.at) && CONDITION.test(piece.words) && covered(piece) * 2 < piece.to - piece.from)
      .map((piece) => `没引：${piece.words}`),
    ...(text ? ALSO_SAID.flatMap(([source, said]) => (source.test(quote) && !said.test(text) ? [`引了，中文没提：${quote.match(source)![0]}`] : [])) : []),
  ];
}

/** 一份文件里所有带引文的条目，连同它们的中文。 */
export function quotesOf(document: LawDocument) {
  const join = (...parts: (string | null | undefined)[]) => parts.filter(Boolean).join("；");
  return [
    ...(document.changes ?? []).map((change, i) => ({
      where: `变了什么 ${i + 1}（${change.item ?? change.rule ?? ""}）`,
      quote: change.quote,
      text: join(change.now, change.note),
      from: change.in,
    })),
    ...(document.duties ?? []).map((duty, i) => ({
      where: `谁要做什么 ${i + 1}`,
      quote: duty.quote,
      text: join(duty.who, duty.action, duty.when, duty.otherwise),
      from: duty.in,
    })),
    ...(document.ahead ?? []).map((date, i) => ({ where: `接下来的日子 ${i + 1}`, quote: date.quote, text: join(date.who, date.what), from: date.in })),
    ...(document.why ? [{ where: "为什么改", quote: document.why.quote, text: document.why.text, from: document.why.in }] : []),
    ...(document.comment_how
      ? [{ where: "怎么提意见", quote: document.comment_how.quote, text: document.comment_how.text, from: document.comment_how.in }]
      : []),
    ...(document.starts ? [{ where: "从哪天起施行", quote: document.starts.quote, text: "", from: document.starts.in }] : []),
  ];
}

/** 页面已经照 modality 在前面写了“必须”“可以”“不得”“不用”；做什么那一句再写一遍，读出来就是“必须要……”。 */
const SAID_TWICE = /^(?:必须|可以|不得|不能|不用|不必|无须|一般要|要(?!求)|应(?!急)|须|需|禁止|允许|能)/;

/** 过一阵就不对的话：有没有效、能不能提意见、定稿没有，页面每天照日期和新来的文件写。 */
const GOES_STALE = /正在征求意见|没有?定稿|还在用|现在(?:按这|有效)|[今去明]年/;

/** 底账自己的毛病，每条说清是哪份文件的哪一处；空数组就是没有。 */
export function registerProblems(files: readonly LawFile[], places: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  const sets = files.flatMap((file) => file.sets ?? []);
  const documents = files.flatMap((file) => file.documents ?? []);
  const rules = new Map(sets.flatMap((set) => set.groups.flatMap((group) => group.rules.map((rule) => [rule.id, set.id] as const))));
  const ids = new Set<string>();
  const say = (id: string, message: string) => problems.push(`${id}：${message}`);
  const day = /^\d{4}-\d{2}-\d{2}$/;
  for (const set of sets) {
    if (ids.has(set.id)) say(set.id, "编号重复");
    if (!/^[a-z0-9-]{3,60}$/.test(set.id)) say(set.id, "编号只用小写字母、数字和短横");
    ids.add(set.id);
    if (!places.has(set.place)) say(set.id, `不认识的地区 ${set.place}`);
    for (const fact of set.facts) if (rules.get(fact) !== set.id) say(set.id, `速查里的 ${fact} 不是这套规定的`);
  }
  if (rules.size !== sets.reduce((n, set) => n + set.groups.reduce((m, group) => m + group.rules.length, 0), 0)) problems.push("规则编号有重复");
  const known = new Set(documents.map((document) => document.id));
  const touched = new Set<string>();
  for (const document of documents) {
    const { id } = document;
    if (ids.has(id)) say(id, "编号重复");
    ids.add(id);
    // 追踪时每一步的编号是“做了什么_文件编号”，合起来最多 80 个字符。
    if (!/^[a-z0-9-]{3,60}$/.test(id)) say(id, "编号只用小写字母、数字和短横，最多 60 个字符");
    if (!places.has(document.place)) say(id, `不认识的地区 ${document.place}`);
    if (!/^https?:\/\/[^/]+\/.+/.test(document.url)) say(id, "要有直达这一份的官方链接");
    if (document.headline.length > 42) say(id, `一句话结论 ${document.headline.length} 字，最多 42 字`);
    if ((document.summary ?? "").length > 300) say(id, "摘要超过 300 字");
    for (const [name, value] of Object.entries(document.dates)) if (value && !day.test(value)) say(id, `日期 ${name} 写法不对`);
    if (document.kind === "draft" && !document.dates.comment_until && !document.open?.length) say(id, "征求意见稿要有截止日，没写就在“要留意的”里说明");
    const { added } = document;
    if (added ? !day.test(added) || added < document.dates.published || added <= LAW_FIRST_BATCH : document.dates.published > LAW_FIRST_BATCH)
      say(id, `added 写补进底账的那天；${LAW_FIRST_BATCH} 以后补的都要写，首批的不写`);
    if (document.comment_how && !document.dates.comment_until) say(id, "写了怎么提意见，却没有征求意见的截止日");
    for (const name of document.sets ?? []) if (!sets.some((set) => set.id === name)) say(id, `没有这套规定 ${name}`);
    for (const repeal of document.repeals ?? []) if (repeal.document && !known.has(repeal.document)) say(id, `废止的 ${repeal.document} 不在底账里`);
    for (const { rule, what, kind } of document.ahead ?? []) {
      if (rule && !rules.has(rule)) say(id, `“${what}”说的规则 ${rule} 不在底账里`);
      if (!rule && document.kind === "rule" && kind !== "comment") say(id, `“${what}”要写明说的是哪条规则：读者点这个日子，直接到那一条`);
    }
    for (const from of new Set((document.changes ?? []).flatMap((change) => change.from ?? [])))
      if (from > document.checked.on && from !== document.dates.effective && !document.ahead?.some((date) => date.day === from))
        say(id, `${from} 才起用的规定，这一天也要写进 ahead：不然“接下来”里看不到`);
    const derived = document.derived ?? {};
    const days = [...Object.values(document.dates).filter((value) => value != null), ...Object.keys(derived).filter((key) => day.test(key))];
    for (const row of quotesOf(document)) {
      if (row.quote.trim().length < 8) say(id, `${row.where} 没有引文`);
      const missing = unsourced(row.text, { quotes: row.quote, days, derived });
      if (missing.length) say(id, `${row.where} 里这些数在引文里找不到：${missing.join("、")}`);
    }
    for (const { action } of document.duties ?? [])
      if (SAID_TWICE.test(action)) say(id, `“${action}”开头又写了一遍必须、可以、不得：页面已经照 modality 写在前面`);
    // 读者打开“原文没直接写的几处”，看到的是一个数、它在哪、怎么来的：页面上要找得到，还要认得出是哪一个。
    const told = [
      ...quotesOf(document).map((row) => row.text),
      ...(document.changes ?? []).map((change) => change.before ?? ""),
      ...(document.open ?? []),
      document.headline,
      document.summary ?? "",
    ].map(contentOf);
    for (const figure of Object.keys(derived)) {
      if (day.test(figure)) continue;
      const after = new Set(told.flatMap((text) => [...text.matchAll(spotsOf(figure))].map((at) => text.slice(at.index + figure.length).trimStart()[0])));
      if (!after.size) say(id, `derived 里的“${figure}”，中文里没有这个写法`);
      else if (BARE.test(figure) && after.size > 1)
        say(id, `derived 里的“${figure}”，中文里说的不止一样（后面接着${[...after].join("、")}）：连单位一起写，例如“2 年”`);
    }
    for (const change of document.changes ?? []) {
      if (change.rule) {
        if (!rules.has(change.rule)) say(id, `没有这条规则 ${change.rule}`);
        touched.add(change.rule);
      } else if (!change.item) say(id, "没有归到规则的改动要写名称");
      if ((change.now === null) !== (change.change === "removed")) say(id, `${change.item ?? change.rule} 只有取消的才没有“现在”`);
      if (change.change === "new" && change.before) say(id, `${change.item ?? change.rule} 写了新规定，不该有“原来”`);
      if (change.before) {
        if (!change.before_from) say(id, `${change.item ?? change.rule} 的“原来”没写出处`);
        else {
          const missing = unsourced(change.before, { quotes: change.before_from.quote, days, derived });
          if (missing.length) say(id, `${change.item ?? change.rule} 的“原来”里这些数在引文里找不到：${missing.join("、")}`);
        }
      }
      for (const text of [change.now, change.before]) if ((text ?? "").length > 90) say(id, `${change.item ?? change.rule} 超过 90 字`);
    }
    const all = {
      quotes:
        quotesOf(document)
          .map((row) => row.quote)
          .join("\n") + JSON.stringify(document.project ?? ""),
      days,
      derived,
    };
    for (const [name, text] of [
      ["一句话结论", document.headline],
      ["摘要", document.summary ?? ""],
    ] as const) {
      const missing = unsourced(text, all),
        stale = GOES_STALE.exec(text)?.[0];
      if (missing.length) say(id, `${name}里这些数在引文里找不到：${missing.join("、")}`);
      if (stale) say(id, `${name}里的“${stale}”过一阵就不对了：是哪年就写哪年；有没有效、能不能提意见、定稿没有，由页面照日期写`);
    }
  }
  for (const [rule, set] of rules) if (!touched.has(rule)) say(set, `规则 ${rule} 没有哪份文件写过`);
  return [...problems, ...documents.flatMap(startProblems), ...historyProblems(sets, documents), ...oldTextProblems(documents)];
}

function dayAfter(day: string, days: number, years = 0): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y! + years, m! - 1, d! + days)).toISOString().slice(0, 10);
}

/**
 * 生效日、到期日照官方那一句重算一遍：写了日期的就是那天，“公布次日”加一天，“有效期 N 年”到满 N 年的前一天。
 * 没写日期、又不是公布当天的，算法要写进 derived，读者看得到这天是怎么来的。
 */
function startProblems({ id, dates, starts, derived = {} }: LawDocument): string[] {
  const { signed, published, effective, expires } = dates;
  if (!effective) return starts || expires ? [`${id}：有施行的那一句或到期日，却没写生效日`] : [];
  if (!starts) return derived[effective] ? [] : [`${id}：生效日没有出处；抄下写着它的那一句，法律自己没写的把算法写进 derived`];
  const { quote } = starts;
  const two = (value: number) => String(value).padStart(2, "0");
  const written = daysInSource(quote).flatMap(({ y, m, d }) => (y && d ? [`${y}-${two(m)}-${two(d)}`] : []));
  const told = written.length
    ? written
    : /h[áa]biles|工作日/i.test(quote)
      ? [effective] // 要扣掉假日，照 derived 里写的算法看
      : /siguiente/i.test(quote)
        ? [dayAfter(published, 1)]
        : /publicaci[óo]n/i.test(quote)
          ? [published]
          : /suscripci[óo]n|dictado/i.test(quote)
            ? [signed]
            : /(?:发布|公布|印发|下发)之日/.test(quote)
              ? [published, signed]
              : [];
  const problems: string[] = [];
  if (!told.includes(effective)) problems.push(`${id}：生效日写的是 ${effective}，和原文“${quote}”对不上`);
  if (!written.length && effective !== published && !derived[effective]) problems.push(`${id}：生效日 ${effective} 是推算的，算法要写进 derived`);
  const years = quote.match(/有效期为?\s*(\d+|[一二三四五六七八九十]+)\s*年/)?.[1];
  const end = years ? dayAfter(effective, -1, chineseNumber(years) ?? Number(years)) : expires && derived[expires] ? expires : undefined;
  if (expires !== end) problems.push(`${id}：到期日写的是 ${expires ?? "没有"}，照原文算是 ${end ?? "没有"}`);
  return problems;
}

/** 读者会看到“原来怎样没查到”的，文件的“要留意的”里要说明旧条文没取到。草案接现行的那一步，地方的只接同一个地方的。 */
function oldTextProblems(documents: readonly LawDocument[]): string[] {
  const dayOf = (document: LawDocument, change: LawChange) => change.from ?? document.dates.effective ?? document.dates.published;
  const written = documents.flatMap((document) =>
    document.kind === "draft" ? [] : (document.changes ?? []).map((change) => ({ document, rule: change.rule, on: dayOf(document, change) })),
  );
  return documents.flatMap((document) => {
    if (document.open?.some((line) => /没有?取到/.test(line))) return [];
    const lost = (document.changes ?? []).filter(
      (change) =>
        (change.change === "changed" || change.change === "removed") &&
        !change.before &&
        !written.some(
          (step) =>
            change.rule &&
            step.rule === change.rule &&
            step.document !== document &&
            step.document.place === document.place &&
            step.on <= dayOf(document, change),
        ),
    );
    return lost.length
      ? [`${document.id}：${lost.map((change) => change.item ?? change.rule).join("、")} 改了，却接不上旧条文；没取到的在“要留意的”里说明`]
      : [];
  });
}

/** 一条规定的先后要排得出来：同一天只有一份文件说了算；写着现在规定的那份没有被废止。 */
function historyProblems(sets: readonly LawSet[], documents: readonly LawDocument[]): string[] {
  const problems: string[] = [];
  const place = new Map(sets.flatMap((set) => set.groups.flatMap((group) => group.rules.map((rule) => [rule.id, set.place] as const))));
  const steps = new Map<string, { on: string; document: LawDocument; change: LawChange }[]>();
  for (const document of documents)
    for (const change of document.changes ?? []) {
      if (!change.rule || document.kind === "draft" || document.place !== place.get(change.rule)) continue;
      steps.set(change.rule, [
        ...(steps.get(change.rule) ?? []),
        { on: change.from ?? document.dates.effective ?? document.dates.published, document, change },
      ]);
    }
  const ended = new Map(
    documents.flatMap((document) =>
      document.kind === "draft"
        ? []
        : (document.repeals ?? []).flatMap((repeal) =>
            repeal.document ? [[repeal.document, document.dates.effective ?? document.dates.published] as const] : [],
          ),
    ),
  );
  for (const [rule, list] of steps) {
    list.sort((a, b) => (a.on < b.on ? -1 : 1));
    for (const [i, { on, document, change }] of list.entries()) {
      if (list[i + 1]?.on === on) problems.push(`${rule}：${document.id} 和 ${list[i + 1]!.document.id} 同一天都写了这条，分不出先后`);
      const earlier = list.slice(0, i);
      if (change.change === "new" && earlier.at(-1)?.change.now)
        problems.push(`${rule}：${document.id} 写成“以前没有”，可是 ${earlier.at(-1)!.document.id} 写过这条`);
      const old = [...earlier.map((step) => step.change.quote), change.before_from?.quote ?? ""].map(flatten);
      if (["new", "changed"].includes(change.change) && change.quote.split(/\s…\s/).every((part) => old.some((quote) => quote.includes(flatten(part)))))
        problems.push(`${rule}：${document.id} 写成“改了”，引文却和更早的一字不差；没变的写 restated，变了的引变了的那几句`);
    }
    const last = list.at(-1)!;
    const end = ended.get(last.document.id);
    if (end) problems.push(`${rule}：最后写它的 ${last.document.id} 已在 ${end} 废止，废止它的那份没说这条怎么办`);
  }
  return problems;
}
