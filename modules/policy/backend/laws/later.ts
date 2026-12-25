/**
 * 后来的文件对它做了什么（TASK-1073）：整份被废止、改了几条、草案的正式文本公布了。一份文件只写自己改了谁、废止了谁，
 * 这里倒过来认。认得准的才写成事实；是不是这一份、哪天起废止说不清的，写“还没核实”，不再当它有效。
 * 纯函数，不连数据库。
 */
import type { LawListed, LawStatus } from "@amp/contracts/http/laws";
import { bodyNamedFirst, issuerProvince } from "@amp/industry/policy-issuers";
import { citationKey, citationLabel, instrumentsIn } from "../core/ar-instruments.ts";
import { chineseCitation, citesItself, lookupKeys, sameDocument } from "../core/citations.ts";
import { AS_WRITTEN, SOME_ARTICLES } from "../core/lifecycle.ts";
import { foldKeepingPositions } from "../core/written-dates.ts";
import { plainName } from "../core/zh-names.ts";
import { isPlainTitle, issuersIn, ruleNames, titleNames } from "./names.ts";
import type { LawAct, LawCited, LawEntry } from "./shape.ts";
import { daysBetween, nextDay } from "./state.ts";

export interface Later {
  /** 整份废止它的；on 是哪天起，是不是它、哪天起还没核实的是 null。 */
  readonly ended: { readonly by: string; readonly on: string | null } | null;
  /** 改了、更正了它，或者废止了它几条的，新的在前。 */
  readonly amended: readonly { readonly by: string; readonly clause: string | null }[];
  /** 草案的正式文本。 */
  readonly final: string | null;
}
type Links = ReadonlyMap<string, ReadonlySet<string>>;
type Told = "repealed" | "amended" | "final";
export interface Relations {
  readonly later: ReadonlyMap<string, Later>;
  /** 和它有关系的几份：谁改了谁、谁废止了谁、草案和同一份规定的正式文件。 */
  readonly near: Links;
  /** 底账的文件逐条对过以后，库里又有哪几份动了它；认不准、还没核实的也算。 */
  readonly fresh: Links;
  /** 后来整理进底账的一份，还只在库里时，哪几份的页面就已经写着是它动的，写的是哪一种。 */
  readonly told: ReadonlyMap<string, ReadonlyMap<string, Told>>;
  /** by 这一份提到的是哪一份；没有、认不准是 undefined。 */
  readonly cited: (by: string, one: LawCited) => string | undefined;
}

/** 一份文件：别人怎么叫它，它说了别人什么。 */
interface Party {
  id: string;
  /** 底账里的，是逐条对过原文那天；库里的是 null。 */
  checked: string | null;
  /** 哪国的，全国的还是哪个省的。库里有的省的文件，地方只记到国家，所以看机关名。 */
  seat: string;
  /** 阿根廷的，哪个机关的；联合发的有好几个，看不出是谁发的一个也没有。 */
  bodies: ReadonlySet<string>;
  title: string;
  /** 国内的：别人会怎么叫它；它是哪几份规定，不带阶段；谁发的。 */
  called: readonly string[];
  names: readonly string[];
  issuers: readonly string[];
  number: string | null;
  /** 文号写全了才有；一样的就是同一份，隔多久、在哪里登的都是。 */
  identity: string | null;
  draft: boolean;
  published: string | null;
  since: string | null;
  /** 它从哪天起算数；没核实是 null。 */
  on: string | null;
  /** 底账自己写明它哪天起被废止。 */
  ended: string | null;
  acts: readonly LawAct[];
  /** 底账的，它还只在库里的时候。 */
  twin: Party | null;
}
const HAN = /\p{Script=Han}/u;
const BODY_WORD = String.raw`(?:ministerios?|(?:sub)?secretarias?|direccion|administracion|agencia|ente|comision|consejo|instituto|superintendencia|servicio|autoridad|jefatura|poder|banco|departamento|gobierno|tribunal|unidad|registro|gendarmeria|prefectura|policia|fabricaciones|sindicatura|auditoria|oficina|junta|camara|legislatura|universidad|municipalidad)\b`,
  BODIES = new RegExp(String.raw`\b${BODY_WORD}`, "gu"),
  /** “ex”“entonces”：改了名的机关。 */
  FORMER = String.raw`(?:(?:ex|entonces|actual|citad[ao]|referid[ao]|mencionad[ao])[\s-]+)*`,
  /** 两个机关中间写着 y、逗号的，是一起发的；写着 del 的，后面那个管着前面的。 */
  TOGETHER = new RegExp(String.raw`(?:[,;./–-]|\b[ye])\s*(?:(?:por|del?|el|l[ao]s?)\s+)*${FORMER}$`, "u"),
  UNDER = new RegExp(String.raw`(?:[(]|\bdel?\s+(?:l[ao]s?\s+)?${FORMER})$`, "u");
/**
 * 一段西语里写着的机关，只给表里有的，不给管着它们的：“Secretaría de Minería y Ministerio de …”是两个，
 * “Secretaría de Minería del Ministerio de Economía”只有前面那个。names 表示这段话只有机关名，公报的抬头先印上级，中间什么也不写。
 */
function bodiesIn(text: string, names = false): string[] {
  const folded = foldKeepingPositions(text),
    starts = [...folded.matchAll(BODIES)].map(({ index }) => index),
    pieces = starts.map((from, i) => folded.slice(from, starts[i + 1])),
    isUnder = (piece: string | undefined) => piece !== undefined && UNDER.test(piece) && !TOGETHER.test(piece);
  return pieces.flatMap((piece, i) => {
    const runsOver = names && i + 1 < pieces.length && !TOGETHER.test(piece) && !UNDER.test(piece);
    return runsOver || isUnder(pieces[i - 1]) ? [] : (bodyNamedFirst(piece) ?? []);
  });
}
/** 哪几个机关的，不带国名、省名和上级的部。写的是登它的公报、法规网站，或者只写了政府的，看不出是谁发的。 */
function bodiesOf(authority: string): ReadonlySet<string> {
  if (/公报|信息系统|政府$/u.test(authority)) return new Set();
  const listed = authority.replace(/（[^）]*）/gu, "").split("、");
  // 有一个不在表里，整串就还是西语：认得出的几个也算，可是对不全，不会认成“准”。
  return new Set([...listed, ...(HAN.test(authority) ? [] : bodiesIn(authority, true))].map((one) => one.replace(/^.*(?:阿根廷|省|部(?!长))(?=.)/u, "")));
}
/** 一段话里的文号，写全了是什么：年份隔着别的字的也读出来（“290-E-JUJ-SMH#MM/2024”“001/JEMAP/2026”），号前面的 0 不算。 */
const numbersIn = (text: string) =>
  instrumentsIn(text).map(({ cited, from, to }) => {
    const [behind = ""] = text.slice(to).match(text[to - 1] === "-" ? /^[^\s,;()]+/u : /^[-/][^\s,;()]+/u) ?? [];
    const year = cited.kind === "ley" ? null : (cited.year ?? behind.match(/(?<!\d)((?:19|20)\d{2})\D*$/u)?.[1] ?? null);
    return { cited: { ...cited, number: cited.number.replace(/^0+(?=\d)/u, ""), year }, from, to: to + behind.length };
  });
/** “RESOLUCIÓN M.E.yM.-N° 100/2026”，种类和号的中间印着机关的缩写。 */
const INITIALED = /^(\p{L}[\p{L} ]*?)\s+(?:\p{L}{1,3}\.[\s/-]*)+\p{L}{0,3}[\s/-]*(?=N[°º]\s*\d)/u;
/**
 * 西语引用写“Decreto 749/2024”。底账的文号不带种类：法律只写号，别的照官方标题开头那几个字；库里没记文号的也看标题。
 * 省公报常只印“DECRETO N° 84”，号是签署那年的。
 */
function citedAs({ instrument, number, title, original_title }: LawListed, signed: string | null): string | null {
  const printed = original_title ?? title;
  if (HAN.test(printed)) return number;
  const [own, heading] = [number ?? "", printed].map((text) => text.replace(INITIALED, "$1 ")) as [string, string];
  const stated = numbersIn(own)[0];
  if (!stated && number && /(?:法律|法典)$/u.test(instrument ?? "")) return `Ley ${number}`;
  const first = stated ?? numbersIn(heading)[0];
  if (!first || (!stated && first.from !== 0)) return null;
  const { cited } = first,
    year = cited.year ?? own.match(/\/\s*((?:19|20)\d{2})\s*$/u)?.[1] ?? signed?.slice(0, 4) ?? null;
  return citationLabel({ ...cited, year: cited.kind === "ley" ? null : year });
}
/** 引文说的是哪个文号，写全；同一个号在引文里写着不同年份的，不填年份。 */
function inFull({ citation, quote }: LawCited): string {
  const own = numbersIn(citation)[0]?.cited;
  if (!own) return citation;
  const label = citationLabel(own),
    years = new Set(numbersIn(quote ?? "").flatMap(({ cited }) => (sameDocument(citationLabel(cited), label) ? [cited.year] : [])));
  return own.year || years.size !== 1 ? label : citationLabel({ ...own, year: [...years][0]! });
}
/** 各机关的决议、处置令各排各的号，光有号认不准。 */
const NUMBERED_APART: readonly string[] = ["resolucion", "resolucion_conjunta", "disposicion"];
/** 税务局这类机关的“一般决议”和普通决议也各排各的号。 */
const isGeneral = (text: string) => /\bgeneral\b/iu.test(text);
function identityOf({ seat, draft, number, bodies, names }: Pick<Party, "seat" | "draft" | "number" | "bodies" | "names">): string | null {
  if (!number) return null;
  const cited = citationKey(number),
    own = chineseCitation(number.replace("中华人民共和国", "")).number;
  if (cited) {
    const { kind, year } = cited,
      apart = NUMBERED_APART.includes(kind);
    if ((!year && kind !== "ley") || (apart && !bodies.size)) return null;
    return [seat, draft, kind === "dnu" ? "decreto" : kind, cited.number, year, ...(apart ? [isGeneral(number), ...[...bodies].sort()] : [])].join("|");
  }
  // “应急管理部令第4号”没有年份，名字也要一样：主席令每一届都从头排。
  if (!own?.by || (own.key.startsWith("/") && !names.length)) return null;
  return [seat, draft, own.by, own.of, own.key, ...(own.key.startsWith("/") ? names : [])].join("|");
}
const HELD: readonly LawStatus[] = ["in_force", "one_project", "expired", "repealed"];
function partyOf({ listed, times, since, acts, twin }: LawEntry, checked: string | null): Party {
  const { place, authority } = listed,
    title = listed.original_title ?? listed.title,
    chinese = HAN.test(title),
    draft = times.kind === "draft";
  const known = {
    seat: `${(place.parent ?? place).code}${issuerProvince(authority) ?? ""}`,
    bodies: bodiesOf(authority),
    names: chinese ? ruleNames(title, draft) : [],
    number: citedAs(listed, times.signed),
    draft,
  };
  return {
    ...known,
    id: listed.id,
    checked,
    title: chinese ? title : title.replace(/\s*\([^()]*\)\s*$/u, ""),
    called: chinese ? [plainName(title), ...titleNames(title)] : [],
    // “国务院办公厅、中国政府网”是登它的网站，“原文页面没有写明”也不是机关。
    issuers: chinese ? issuersIn(title, /网(?:、|$)|没有写明/u.test(authority) ? [] : authority.split("、")) : [],
    identity: identityOf(known),
    published: times.published,
    since,
    on: times.effective ?? (checked || HELD.includes(listed.status) ? times.published : null),
    ended: times.ended,
    acts,
    twin: twin && partyOf(twin, null),
  };
}

const overlap = (some: readonly string[], others: readonly string[]) => some.some((one) => others.some((other) => one.includes(other) || other.includes(one)));
/** 说的是同一份规定：名字一样；“关于……的决定”这样各部门都有的，还要是同一个机关的。 */
const sameRule = (a: Party, b: Party) => a.names.some((name) => b.names.includes(name) && (!isPlainTitle(name) || overlap(a.issuers, b.issuers)));
const isSame = (a: Party, b: Party) => a === b || (a.identity !== null && a.identity === b.identity);
/** 公布的日子最多差这么多天；有一份不知道哪天公布的，不算。 */
const within = (days: number, a: Party, b: Party) => !!a.published && !!b.published && Math.abs(daysBetween(a.published, b.published)) <= days;
/** 两份的文号都读得懂，又不是一个；“第二十二号”这样的读不懂。 */
const differNumbers = (a: Party, b: Party) =>
  !!a.number && !!b.number && !sameDocument(a.number, b.number) && [a.number, b.number].every((one) => citationKey(one) ?? chineseCitation(one).number);
/**
 * 多半是同一份，两处各收了一遍：名字一样，前后差不到一个月，文号不打架。只用在两份说着同一件事的时候；
 * 光凭这些就把两份并成一份，会把一份说的话安到另一份头上。
 */
const isCopy = (a: Party, b: Party) => isSame(a, b) || (a.seat === b.seat && a.draft === b.draft && sameRule(a, b) && within(31, a, b) && !differNumbers(a, b));
const LAST = "9999";
const firstCome = (a: Party, b: Party) =>
  Number(!a.checked) - Number(!b.checked) ||
  (a.since ?? LAST).localeCompare(b.since ?? LAST) ||
  (a.published ?? LAST).localeCompare(b.published ?? LAST) ||
  (a.id < b.id ? -1 : 1);
/** 同一份收了几遍的归在一起。有文号的先各归各的，没文号的再并进去：哪一份先收到的，归出来都一样。 */
function together(parties: Iterable<Party>): Party[][] {
  const groups: Party[][] = [],
    ordered = [...new Set(parties)].sort(
      (a, b) => Number(!a.number) - Number(!b.number) || (a.published ?? LAST).localeCompare(b.published ?? LAST) || (a.id < b.id ? -1 : 1),
    );
  for (const party of ordered) {
    const own = groups.find(([first]) => isCopy(first!, party));
    if (own) own.push(party);
    else groups.push([party]);
  }
  return groups.map((group) => group.sort(firstCome));
}
/** 同一份收了几遍的，只留先来的那一份；底账的在前。 */
const once = (parties: Iterable<Party>) =>
  together(parties)
    .map(([first]) => first!)
    .sort(firstCome);

const CODE = String.raw`[(]?\b[a-z]{2,6}-\d{4}-\d+-[^\s()]*[)]?`;
/** 号的后面、机关的前面还会写的：日期、电子文号、公报、同一串里别的号。 */
const BETWEEN = new RegExp(
    String.raw`^(?:[\s,;…)]+|[ye]\s+(?=\d|n)|n(?:ros?|°|º|os?)?\.?\s*(?=\d)|${CODE}|[(]b\.?\s?o\.?[^()]*[)]|\d[\d.]*(?:\s*/\s*\d{2,4})?|(?:del?|de\s+fecha)\s+\d{1,2}\s*[°º]?\s+de\s+[a-z]+\s+(?:del?\s+)?\d{4}|(?:amb[ao]s|tod[ao]s)\b)*`,
    "u",
  ),
  /** “de la ex …”“, dictada por el …”“del registro de la …”“（…”，后面就是机关。 */
  WHOSE = new RegExp(
    String.raw`^(?:(?:(?:dictad|emitid|emanad|suscript|aprobad|expedid|firmad)[ao]s?\s+)?(?:por\s+(?:l[ao]s?|el)|(?:del\s+registro\s+)?(?:de\s+l[ao]s?|del?))\s+|[(]\s*)${FORMER}`,
    "u",
  ),
  A_BODY = new RegExp(`^${BODY_WORD}`, "u"),
  /** 大写开头的是名字，“AFIP”“S.E.”“Sindicatura General …”；公报、修订后的全文、“Publicada en …”和“ESTA SECRETARÍA”不是别的机关。 */
  NOT_A_NAME = /^(?:b\.?\s?o|t\.?\s?o|est[ae]|boletin|texto|anexo|expediente|publicad[ao]s?|modificad[ao]s?|prorrog[a-z]*)\b/u,
  KIND_WORDS = /^(?:resolucion|disposicion)(?:es)?(?:\s+general(?:es)?)?(?:\s+conjuntas?)?\s*/u,
  /** 话里提到的机关，不管写在哪里；“esta Secretaría”是它自己，“Registro de …”多半是一项制度。 */
  MENTIONED = new RegExp(String.raw`(?<!\best[ae]\s+)\b(?!registro)${BODY_WORD}|${CODE}`, "u"),
  /** 冒号、引号后面是新写的条文，“ARTÍCULO 2°.-”后面是下一条，说的都不是这个号。 */
  ANOTHER_PART = /[:“"«]|\barticulo\s+\d+\s*[°º]?\s*\.?\s*[-–—]/u;
/** 写着机关，没认出是哪个。 */
const UNREAD: ReadonlySet<string> = new Set();
/**
 * 引文里的这个号是哪个机关的，联合决议是哪几个。整句话没提哪个机关，或者写的是“本机关”，是 null：说的是它自己发过的。
 * 认不出的，提到了机关、可是看不出和这个号是不是一起的，引文不全的（太长截短了，程序没读懂后面的话就停在这个号上），都是 UNREAD。
 */
function issuersOf({ quote, citation, clause }: LawCited): ReadonlySet<string> | null {
  const folded = foldKeepingPositions(quote ?? ""),
    all = numbersIn(quote ?? ""),
    joint = citationKey(citation)?.kind === "resolucion_conjunta";
  const isOurs = ({ cited }: (typeof all)[number]) => sameDocument(citationLabel(cited), citation);
  // 截短的引文，省略号后面就从这个号开始。
  const [cut] = [...folded.matchAll(/…\s*,?\s*(?:[ye]\s+)?(?=(\d[\d.]*))/gu)].flatMap(({ index, 0: gap, 1: number }) =>
    Number(number!.replace(/\./gu, "")) === Number(citationKey(citation)?.number) ? [index + gap.length] : [],
  );
  const at = cut ?? all.find(isOurs)?.to;
  if (at === undefined) return UNREAD;
  const end = folded.slice(at).search(ANOTHER_PART),
    said = end < 0 ? folded : folded.slice(0, at + end),
    numbers = all.filter(({ to }) => to <= said.length);

  const skip = (from: number) => from + said.slice(from).match(BETWEEN)![0].length;
  const bodyAt = (start: number): ReadonlySet<string> | null => {
    const whose = said.slice(start).match(WHOSE);
    if (!whose) return null;
    const from = start + whose[0].length,
      name = said.slice(from),
      first = bodyNamedFirst(name);
    if (!first) return A_BODY.test(name) || (/^\p{Lu}/u.test(quote!.slice(from)) && !NOT_A_NAME.test(name)) ? UNREAD : null;
    // “de la Secretaría de Energía y la Secretaría de Minería”，到下一份文件的号为止。
    const beside = joint ? bodiesIn(said.slice(from, numbers.find((next) => next.from > from)?.from)) : [];
    return new Set([first, ...beside].flatMap((one) => [...bodiesOf(one)]));
  };
  /** 写在号后面的。“la Resolución N° 5/2020 y la Resolución N° 6/2021, ambas de la …”是前面几份一起的。 */
  const after = (from: number) => {
    const together = said.slice(from).match(/\b(?:amb[ao]s|tod[ao]s)\s+/u);
    return bodyAt(skip(from)) ?? (together && bodyAt(skip(from + together.index! + together[0].length)));
  };
  /** 写在号前面的：“Resolución de la Secretaría de Energía N° 5/2020”“Resolución SE N° 5/2020”，一串号里后面几个也是。 */
  const before = (i: number): ReadonlySet<string> | null => {
    const { from, to } = numbers[i]!,
      words = said.slice(from, to),
      kind = words.match(KIND_WORDS)?.[0].length ?? 0;
    if (!kind) return i > 0 && skip(numbers[i - 1]!.to) >= from ? before(i - 1) : null;
    return words.slice(kind).replace(/(?:\bn(?:ros?|°|º|os?)?\.?\s*[°º]?\s*)?\d.*$/u, "") ? (bodyAt(from + kind) ?? UNREAD) : null;
  };
  const beside = numbers.map((one, i) => ({ ours: isOurs(one), bodies: before(i) ?? after(one.to) })),
    found = [...beside.flatMap(({ ours, bodies }) => (ours ? [bodies] : [])), cut === undefined ? null : after(cut)].filter((one) => one !== null);
  if (found.length) return new Set(found.map((one) => [...one].sort().join())).size === 1 ? found[0]! : UNREAD;
  const isMentioned = MENTIONED.test(said) || beside.some(({ bodies }) => bodies !== null),
    isCutShort = said.slice(0, at).includes("…") || said.endsWith("…") || (clause === AS_WRITTEN && skip(at) >= said.length);
  return isMentioned || isCutShort ? UNREAD : null;
}

/** 认得准就是这一份，还是只能说像。 */
type Match = { party: Party; sure: boolean };
const isAfter = (a: Party, b: Party) => !!a.published && !!b.published && a.published > b.published;
/** 1970 年以后全国的法律都在两万号以上，各省的到不了这么多。 */
const NATIONAL_LAW = 20_000;
/**
 * 引文写的是这一年的，是不是它；null 是对不上，false 是说不准。文号没印年份、也读不出哪天签的，看哪年公布：
 * 头三个月公布的，也可能是头一年签的。
 */
function inYear(year: string | null, { number, published }: Party): boolean | null {
  if (!year) return false;
  if (!number || citationKey(number)?.year) return true;
  if (!published) return false;
  const [own, month] = published.split("-") as [string, string],
    late = Number(own) - Number(year);
  if (month <= "03") return late === 0 || late === 1 ? false : null;
  return late === 0 || null;
}
function spanish(cited: LawCited, by: Party, near: readonly Party[]): Match[] {
  const { citation } = cited,
    key = citationKey(citation),
    law = key?.kind === "ley";
  const seat = law && Number(key.number) >= NATIONAL_LAW ? "AR" : by.seat;
  return near.flatMap((party) => {
    if (party.seat !== seat || !(key && party.number ? sameDocument(citation, party.number) : citesItself(citation, party.title, null))) return [];
    // 法律的号不重复；别的没写年份，就不会是比它晚公布的。
    const dated = law || !key || inYear(key.year, party);
    if (dated === null || (!law && !key?.year && isAfter(party, by))) return [];
    if (!key || !NUMBERED_APART.includes(key.kind)) return [{ party, sure: dated }];
    if (!party.bodies.size) return [];
    const written = issuersOf(cited),
      bodies = written ?? by.bodies;
    if (!bodies.size) return [{ party, sure: false }];
    const shared = [...party.bodies].filter((body) => bodies.has(body)).length;
    // 联合发的，几个机关都对得上才算准；没写机关的，是这几个机关自己发过的。
    const sure =
      dated && shared === party.bodies.size && (written !== null || shared === bodies.size) && isGeneral(citation) === isGeneral(party.number ?? party.title);
    return shared ? [{ party, sure }] : [];
  });
}
function chinese({ citation }: LawCited, by: Party, near: readonly Party[]): Match[] {
  const { number } = chineseCitation(citation),
    behind = citation.match(/》\s*[（(]([^（）()]*)[）)]\s*$/u),
    name = behind ? citation.slice(0, behind.index! + 1) : citation,
    written = number ? citation : (behind?.[1] ?? null);
  /** 引文里写着是谁的；没写的，是它自己发过的。 */
  const whose = issuersIn(plainName(name), by.issuers);
  const byNumber: Match[] = [],
    byName: Match[] = [];
  for (const party of near) {
    const own = party.number ? chineseCitation(party.number).number : null,
      isCalled = party.called.some((title) => citesItself(name, title, null));
    if (written && party.number) {
      if (!sameDocument(written, party.number)) continue;
      if (number?.by && own?.by) {
        // “部令第4号”各部都有：写了名字的看名字，没写的看是不是它自己那个部的。
        const full = number.by === own.by || isCalled;
        if (full || !behind) byNumber.push({ party, sure: full || overlap(party.issuers, whose) });
        continue;
      }
    }
    // 新办法常和它废止的旧办法同名：公布得更晚的、它自己又收了一遍的，都不是旧的那份。
    if (!isCalled || party.draft || party.seat !== by.seat || isAfter(party, by) || isCopy(party, by)) continue;
    // “2026年第12号公告”没写是谁的公告，要名字也一样；引文写了文号、这一份没有文号的，认不准是不是同一年的那份。
    const known = (!written || !!party.number) && party.published !== null && by.published !== null,
      itself = sameRule(party, by) && !differNumbers(party, by) && within(366, party, by);
    byName.push({ party, sure: known && !itself && (!isPlainTitle(name) || overlap(party.issuers, whose)) });
  }
  // 同名的有好几份，光凭名字说不准是哪一份；一份收了几遍的，还是一份。
  const alone = !byNumber.length && once(byName.map(({ party }) => party)).length === 1;
  return [...byNumber, ...byName.map(({ party, sure }) => ({ party, sure: sure && alone }))];
}
/** 按文号、按名字找一句引用说的是哪几份；不会是它自己。 */
function shelf(parties: readonly Party[]): (cited: LawCited, by: Party) => Match[] {
  const byKey = new Map<string, Set<Party>>();
  for (const party of parties)
    for (const key of [party.number, party.title, ...party.called].flatMap((text) => (text ? lookupKeys(text) : [])))
      byKey.set(key, (byKey.get(key) ?? new Set()).add(party));
  return (one, by) => {
    const isChinese = HAN.test(one.citation),
      cited = isChinese ? one : { ...one, citation: inFull(one) };
    const near = new Set(lookupKeys(cited.citation).flatMap((key) => [...(byKey.get(key) ?? [])]));
    return (isChinese ? chinese : spanish)(
      cited,
      by,
      [...near].filter((party) => !isSame(party, by)),
    );
  };
}

const yearBefore = (day: string) => `${Number(day.slice(0, 4)) - 1}${day.slice(4)}`;
/** 核对那天以前改过它的，核对时都看过了：只算那天和以后公布的，和近一年公布、那天和以后才收到的。同一天分不出先后，算新的。 */
function isNews(checked: string, { published, since }: Pick<Party, "published" | "since">): boolean {
  return (published ?? "") >= checked || ((since ?? "") >= checked && (published ?? since ?? "") > yearBefore(checked));
}
const newestFirst = (a: Party, b: Party) => (b.published ?? "").localeCompare(a.published ?? "") || (a.id < b.id ? -1 : 1);
/** 改了哪几条，先写三处，还有的写“等”。程序读出来的本来就只列前几处，所以不写一共几处。 */
function briefly(clauses: readonly (string | null)[]): string | null {
  const [first, ...others] = new Set(clauses.filter((clause) => clause !== null && clause !== SOME_ARTICLES));
  if (!first) return clauses.find((clause) => clause !== null) ?? null;
  const parts = first.replace(new RegExp(`等(?:${SOME_ARTICLES})?$`, "u"), "").split("、");
  return parts.slice(0, 3).join("、") + (others.length || parts.length > 3 || parts.join("、") !== first ? "等" : "");
}

/**
 * by 整理进底账以前（那时是 twin），party 的页面上写过是它动的：库里的都写；底账的，要看那时算不算核对以后新来的。
 * party 在那以后又核对过，就看不出当时怎样了，当写过。
 */
const wasTold = (party: Party, by: Party, twin: Party) => party.checked === null || party.checked >= (by.since ?? "") || isNews(party.checked, twin);

/** 整份废止；“范围见原文”的说不准，也先这样算。 */
const isWhole = ({ relation, clause }: LawAct) => relation === "repeals" && (clause === null || clause === AS_WRITTEN);
/** by 对一份文件做的一件事；on 是整份废止从哪天起，说不准是 null。 */
type Deed = { by: Party; whole: boolean; on: string | null; clause: string | null };
/** checkedOn 给底账的文件逐条对过原文那天，库里的是 null；idOf 把并进底账的编号换成底账的。 */
export function relate(entries: readonly LawEntry[], checkedOn: (id: string) => string | null, idOf: (id: string) => string): Relations {
  const parties = entries.map((entry) => partyOf(entry, checkedOn(entry.listed.id)));
  const byId = new Map(parties.map((party) => [party.id, party]));
  const find = shelf(parties);
  const matches = (one: LawCited, by: Party): Match[] => {
    const known = one.target && byId.get(idOf(one.target));
    return known ? (isSame(known, by) ? [] : [{ party: known, sure: true }]) : find(one, by);
  };
  const later = new Map<string, Later>(),
    near = new Map<Party, Set<Party>>(),
    fresh = new Map<string, Set<string>>(),
    told = new Map<string, Map<string, Told>>();
  const link = <T>(links: Map<T, Set<T>>, from: T, to: T) => links.set(from, (links.get(from) ?? new Set()).add(to));
  const relatedTo = (one: Party, other: Party) => {
    link(near, one, other);
    link(near, other, one);
  };
  const tell = (by: Party, party: Party, what: Told) => told.set(by.id, (told.get(by.id) ?? new Map<string, Told>()).set(party.id, what));

  const done = new Map<Party, Deed[]>();
  for (const by of parties) {
    const twin = by.draft ? null : by.twin;
    for (const act of [...by.acts, ...(twin?.acts ?? [])])
      for (const { party, sure } of matches(act, by)) {
        const whole = isWhole(act);
        if (sure) relatedTo(by, party);
        if (!party.draft && (sure || whole))
          done.set(party, [...(done.get(party) ?? []), { by, whole, on: sure && act.clause === null ? by.on : null, clause: act.clause }]);
      }
    for (const act of twin?.acts ?? [])
      for (const { party, sure } of matches(act, twin!)) {
        const whole = isWhole(act);
        if (party.draft || !(sure || whole) || !wasTold(party, by, twin!)) continue;
        if (whole || !told.get(by.id)?.has(party.id)) tell(by, party, whole ? "repealed" : "amended");
      }
  }
  /** 底账收了的，后来在别处又收一遍，不算新来的。 */
  const kept = parties.filter(({ checked }) => checked !== null);
  const isFresh = (checked: string, by: Party) => by.checked === null && isNews(checked, by) && !kept.some((one) => isCopy(one, by));
  for (const [party, deeds] of done) {
    const ends: { by: Party; on: string | null }[] = [],
      amends: { by: Party; clauses: (string | null)[] }[] = [];
    for (const group of together(deeds.map(({ by }) => by))) {
      const by = group[0]!,
        own = deeds.filter((deed) => group.includes(deed.by));
      if (party.checked !== null) {
        // 底账里谁改了谁，底账自己逐条写着；核对那时已经有的，核对时看过了，后来又收了一遍也不再提。
        if (!group.every((one) => isFresh(party.checked!, one))) continue;
        link(fresh, party.id, by.id);
      }
      const [whole, some] = [own.filter((deed) => deed.whole), own.filter((deed) => !deed.whole)];
      const on = whole.flatMap((deed) => deed.on ?? []).sort()[0] ?? null;
      // 底账自己写明哪天起废止的照底账，除非新来的认得准、还更早。
      if (whole.length && (party.ended === null || (on !== null && on < party.ended))) ends.push({ by, on });
      if (some.length) amends.push({ by, clauses: some.map(({ clause }) => clause) });
    }
    const [end] = ends.sort((a, b) => (a.on ?? LAST).localeCompare(b.on ?? LAST) || firstCome(a.by, b.by));
    if (!end && !amends.length) continue;
    later.set(party.id, {
      ended: end ? { by: end.by.id, on: end.on } : null,
      amended: amends
        .filter(({ by }) => by !== end?.by)
        .sort((a, b) => newestFirst(a.by, b.by))
        .map(({ by, clauses }) => ({ by: by.id, clause: briefly(clauses) })),
      final: null,
    });
  }

  const formal = Map.groupBy(
    parties.flatMap((party) => (party.draft ? [] : party.names.map((name) => ({ name, party })))),
    ({ name }) => name,
  );
  for (const draft of parties.filter((party) => party.draft)) {
    const named = draft.names.map((name) =>
      (formal.get(name) ?? []).flatMap(({ party }) =>
        party.seat === draft.seat && (!isPlainTitle(name) || overlap(party.issuers, draft.issuers)) ? [party] : [],
      ),
    );
    for (const party of named.flat()) relatedTo(draft, party);
    // 后来公布的是它的正式文本，早先公布的是它打算改的那一份。几份一起征求意见的，都公布了才算，写最后公布的那一份。
    const issued = named.map((parties) =>
      once(parties.filter((party) => isAfter(party, draft)))
        .sort(newestFirst)
        .at(-1),
    );
    const [final] = issued.flatMap((party) => party ?? []).sort(newestFirst);
    if (!final || issued.includes(undefined)) continue;
    later.set(draft.id, { ended: null, amended: [], final: final.id });
    if (final.twin && final.twin.seat === draft.seat && sameRule(final.twin, draft)) tell(final, draft, "final");
    if (draft.checked !== null && isFresh(draft.checked, final)) link(fresh, draft.id, final.id);
  }
  return {
    later,
    near: new Map([...near].map(([party, others]) => [party.id, new Set(once(others).map(({ id }) => id))])),
    fresh,
    told,
    cited(id, one) {
      const by = byId.get(id);
      return by && once(matches(one, by).flatMap(({ party, sure }) => (sure ? [party] : [])))[0]?.id;
    },
  };
}

const OVER: readonly LawStatus[] = ["expired", "repealed"];
/** 后来的文件动过以后，这一份今天是什么样。 */
export function withLater(entry: LawEntry, { ended, final }: Later, today: string): LawEntry {
  const { listed, times, days } = entry;
  if (final) return { ...entry, days: [], listed: { ...listed, status: "final_published", next: null } };
  // 底账自己写明废止了的，照底账。
  if (!ended || (listed.status === "repealed" && listed.basis === "register")) return entry;
  // 底账的都逐条对过原文，新来的文件还没有：到了日子也先写“还没核实”。
  const on = ended.on !== null && (ended.on > today || listed.basis !== "register") ? ended.on : null;
  const status = on !== null && on <= today ? "repealed" : on !== null || OVER.includes(listed.status) ? listed.status : "unknown";
  const left = on === null ? days : days.filter(({ date }) => date < on);
  return {
    ...entry,
    days: left,
    times: { ...times, ended: on },
    listed: { ...listed, status, next: OVER.includes(status) ? null : nextDay(left) },
  };
}
