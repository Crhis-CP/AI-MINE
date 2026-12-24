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
export interface Relations {
  readonly later: ReadonlyMap<string, Later>;
  /** 和它有关系的几份：谁改了谁、谁废止了谁、草案和同一份规定的正式文件。 */
  readonly near: Links;
  /** 底账的文件逐条对过以后，库里又有哪几份动了它；认不准、还没核实的也算。 */
  readonly fresh: Links;
  /** 后来整理进底账的一份，还只在库里时，哪几份的页面就已经写着是它动的。 */
  readonly told: Links;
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
  twin: LawEntry["twin"];
}
const HAN = /\p{Script=Han}/u;
const BODY_WORD = String.raw`(?:ministerios?|(?:sub)?secretarias?|direccion|administracion|agencia|ente|comision|consejo|instituto|superintendencia|servicio|autoridad|jefatura|poder|banco|departamento|gobierno|tribunal|unidad|registro)\b`,
  BODIES = new RegExp(String.raw`\b${BODY_WORD}`, "gu");
/** 一段西语里写着的机关，只给表里有的；“Secretaría de Minería y Ministerio de …”是两个。 */
function bodiesIn(text: string): string[] {
  const starts = [...foldKeepingPositions(text).matchAll(BODIES)].map(({ index }) => index);
  return starts.flatMap((from, i) => bodyNamedFirst(text.slice(from, starts[i + 1])) ?? []);
}
/** 哪几个机关的，不带国名、省名和上级的部。写的是登它的公报、法规网站，或者只写了政府的，看不出是谁发的。 */
function bodiesOf(authority: string): ReadonlySet<string> {
  if (/公报|信息系统|政府$/u.test(authority)) return new Set();
  const listed = authority.replace(/（[^）]*）/gu, "").split("、");
  // 有一个不在表里，整串就还是西语：认得出的几个也算，可是对不全，不会认成“准”。
  return new Set([...listed, ...(HAN.test(authority) ? [] : bodiesIn(authority))].map((one) => one.replace(/^.*(?:阿根廷|省|部(?!长))(?=.)/u, "")));
}
/** 西语引用写“Decreto 749/2024”。底账的文号不带种类：法律只写号，别的照官方标题开头那几个字；库里没记文号的也看标题。 */
function citedAs({ instrument, number, title, original_title }: LawListed): string | null {
  const printed = original_title ?? title;
  if (HAN.test(printed) || (number && citationKey(number))) return number;
  if (number && /(?:法律|法典)$/u.test(instrument ?? "")) return `Ley ${number}`;
  const first = instrumentsIn(printed)[0];
  if (first?.from !== 0) return null;
  // “168-E/2026”“N° 001/JEMAP/2026”，年份隔着别的字。
  const { year = null } = first.cited;
  return citationLabel({ ...first.cited, year: year ?? (number ?? printed).match(/\/\s*((?:19|20)\d{2})\s*$/u)?.[1] ?? null });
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
    number: citedAs(listed),
    draft,
  };
  return {
    ...known,
    id: listed.id,
    checked,
    title: chinese ? title : title.replace(/\s*\([^()]*\)\s*$/u, ""),
    called: chinese ? [plainName(title), ...titleNames(title)] : [],
    issuers: chinese ? issuersIn(title, authority.split("、")) : [],
    identity: identityOf(known),
    published: times.published,
    since,
    on: times.effective ?? (checked || HELD.includes(listed.status) ? times.published : null),
    ended: times.ended,
    acts,
    twin,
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
/** 同一份收了几遍的，只留先来的那一份；底账的在前。 */
function once(parties: Iterable<Party>): Party[] {
  const kept: Party[] = [];
  for (const party of [...new Set(parties)].sort(firstCome)) if (!kept.some((one) => isCopy(one, party))) kept.push(party);
  return kept;
}

const CODE = String.raw`[(]?\b[a-z]{2,6}-\d{4}-\d+-[^\s()]*[)]?`;
/** 号的后面、机关的前面还会写的：日期、电子文号、同一串里别的号。 */
const BETWEEN = new RegExp(
    String.raw`^(?:[\s,;…]+|[ye]\s+(?=\d|n)|n(?:ros?|°|º|os?)?\.?\s*(?=\d)|${CODE}|\d[\d.]*(?:\s*/\s*\d{2,4})?|(?:del?|de\s+fecha)\s+\d{1,2}\s*[°º]?\s+de\s+[a-z]+\s+(?:del?\s+)?\d{4}|(?:amb[ao]s|tod[ao]s)\b)*`,
    "u",
  ),
  /** “de la ex …”“, dictada por el …”“del registro de la …”“（…”，后面就是机关。 */
  WHOSE =
    /^(?:(?:(?:dictad|emitid|aprobad|expedid)[ao]s?\s+)?por\s+(?:l[ao]s?|el)\s+|(?:del\s+registro\s+)?(?:de\s+l[ao]s?|del?)\s+|[(]\s*)(?:(?:ex|entonces|actual|citad[ao]|referid[ao]|mencionad[ao])[\s-]+)*/u,
  A_BODY = new RegExp(`^${BODY_WORD}`, "u"),
  /** 只写了缩写：“AFIP”“S.E.”；“B.O.”是公报。 */
  INITIALS = /^(?!B\.?\s?O\b)\p{Lu}[\p{Lu}.&]+(?!\p{Ll})/u,
  KIND_WORDS = /^(?:resolucion|disposicion)(?:es)?(?:\s+general(?:es)?)?(?:\s+conjuntas?)?\s*/u;
/**
 * 引文里，这个号旁边写的是哪个机关，联合决议是哪几个。没写，或者写的是“本机关”，是 null：说的是它自己发过的。
 * 写了但认不出、只给了电子文号、引文里找不到这个号，是 undefined；程序没读懂后面的话、引文就停在这个号上的，也是。
 */
function issuersBeside({ quote, citation, clause }: LawCited): ReadonlySet<string> | null | undefined {
  if (!quote) return undefined;
  const folded = foldKeepingPositions(quote),
    all = instrumentsIn(quote),
    joint = citationKey(citation)?.kind === "resolucion_conjunta";
  const bodyAt = (at: number): ReadonlySet<string> | null | undefined => {
    const whose = folded.slice(at).match(WHOSE);
    if (!whose) return null;
    const from = at + whose[0].length,
      first = bodyNamedFirst(folded.slice(from));
    if (!first) return A_BODY.test(folded.slice(from)) || INITIALS.test(quote.slice(from)) ? undefined : null;
    // “de la Secretaría de Energía y la Secretaría de Minería”，到下一份文件的号为止。
    const beside = joint ? bodiesIn(quote.slice(from, all.find((next) => next.from > from)?.from)) : [];
    const bodies = new Set([first, ...beside].flatMap((one) => [...bodiesOf(one)]));
    return bodies.size ? bodies : undefined;
  };
  const named = all.find(({ cited }) => sameDocument(citationLabel(cited), citation));
  let at: number;
  if (named) {
    // “Resolución de la Secretaría de Energía N° 5/2020”“Resolución SE N° 5/2020”；一串号里后面的几个，前面没有这些字。
    const words = folded.slice(named.from, named.to),
      kind = words.match(KIND_WORDS)?.[0].length ?? 0;
    if (kind && words.slice(kind).replace(/(?:\bn(?:ros?|°|º|os?)?\.?\s*[°º]?\s*)?\d.*$/u, "")) return bodyAt(named.from + kind) ?? undefined;
    at = named.to;
  } else {
    // 截短的引文，省略号后面就从这个号开始。
    const cut = [...folded.matchAll(/…\s*,?\s*(?:[ye]\s+)?(?=(\d[\d.]*))/gu)].find((one) => one[1]!.replace(/\./gu, "") === citationKey(citation)?.number);
    if (!cut) return undefined;
    at = cut.index + cut[0].length;
  }
  const behind = at + folded.slice(at).match(BETWEEN)![0].length,
    beside = bodyAt(behind);
  if (beside !== null) return beside;
  // “la Resolución N° 5/2020 y la Resolución N° 6/2021, ambas de la Secretaría de …”
  const together = folded.slice(at).match(/\b(?:amb[ao]s|tod[ao]s)\s+/u);
  if (together) return bodyAt(at + together.index! + together[0].length);
  if (new RegExp(CODE, "u").test(folded.slice(named?.from ?? at, behind)) || (clause === AS_WRITTEN && behind >= quote.length)) return undefined;
  // 只有后面那一份写了机关，说不准是不是连这一份一起说的。
  const next = all.find(({ from }) => from >= behind);
  return next && issuersBeside({ quote: quote.slice(next.from), citation: citationLabel(next.cited), clause, target: null }) !== null ? undefined : null;
}

/** 认得准就是这一份，还是只能说像。 */
type Match = { party: Party; sure: boolean };
const isAfter = (a: Party, b: Party) => !!a.published && !!b.published && a.published > b.published;
/** 1970 年以后全国的法律都在两万号以上，各省的到不了这么多。 */
const NATIONAL_LAW = 20_000;
/** 引文写的是这一年的，是不是它；null 是对不上，false 是说不准。省公报常只印“DECRETO N° 84”，就看哪年公布；年底签的，年初才登。 */
function inYear(year: string | null, { number, published }: Party): boolean | null {
  if (!year) return false;
  if (!number || citationKey(number)?.year) return true;
  const late = published ? Number(published.slice(0, 4)) - Number(year) : 1;
  return late === 0 || (late === 1 ? false : null);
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
    const beside = issuersBeside(cited),
      bodies = beside === null ? by.bodies : beside;
    if (!bodies?.size) return [{ party, sure: false }];
    const shared = [...party.bodies].filter((body) => bodies.has(body)).length;
    // 联合发的，几个机关都对得上才算准。
    const sure = dated && shared === party.bodies.size && isGeneral(citation) === isGeneral(party.number ?? party.title);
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
  return (cited, by) => {
    const near = new Set(lookupKeys(cited.citation).flatMap((key) => [...(byKey.get(key) ?? [])]));
    return (HAN.test(cited.citation) ? chinese : spanish)(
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
 * by 整理进底账以前，party 的页面上写过是它动的：库里的都写；底账的，要看那时算不算核对以后新来的。party 在那以后又核对过，
 * 就看不出当时怎样了，当写过。
 */
const wasTold = (party: Party, { published, since, twin }: Party) =>
  party.checked === null || party.checked >= (since ?? "") || isNews(party.checked, { published, since: twin!.since });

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
    told = new Map<string, Set<string>>();
  const link = <T>(links: Map<T, Set<T>>, from: T, to: T) => links.set(from, (links.get(from) ?? new Set()).add(to));
  const relatedTo = (one: Party, other: Party) => {
    link(near, one, other);
    link(near, other, one);
  };

  const done = new Map<Party, Deed[]>();
  for (const by of parties)
    for (const act of [...by.acts, ...(by.twin?.acts ?? [])])
      for (const { party, sure } of matches(act, by)) {
        const whole = act.relation === "repeals" && (act.clause === null || act.clause === AS_WRITTEN);
        if (sure) relatedTo(by, party);
        if (party.draft || !(sure || whole)) continue;
        if (by.twin?.acts.includes(act) && wasTold(party, by)) link(told, by.id, party.id);
        done.set(party, [...(done.get(party) ?? []), { by, whole, on: sure && act.clause === null ? by.on : null, clause: act.clause }]);
      }
  for (const [party, deeds] of done) {
    const ends: { by: Party; on: string | null }[] = [],
      amends: { by: Party; clauses: (string | null)[] }[] = [];
    const first = once(deeds.map(({ by }) => by));
    for (const [by, own] of Map.groupBy(deeds, (deed) => first.find((one) => isCopy(one, deed.by))!)) {
      if (party.checked !== null) {
        // 底账里谁改了谁，底账自己逐条写着；核对那时已经有的，核对时看过了，后来又收了一遍也不再提。
        if (own.some((deed) => deed.by.checked !== null || !isNews(party.checked!, deed.by))) continue;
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
    link(told, final.id, draft.id);
    if (draft.checked !== null && final.checked === null && isNews(draft.checked, final)) link(fresh, draft.id, final.id);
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
