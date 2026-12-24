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
import { ownNames } from "../core/zh-names.ts";
import { ruleNames } from "./names.ts";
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
  /** 后来整理进底账的一份，还只在库里时就已经写明它动了哪几份。 */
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
  /** 哪个机关的；联合发的有好几个，看不出是谁发的一个也没有。 */
  bodies: ReadonlySet<string>;
  title: string;
  /** 国内的，标题说的是哪几份规定。 */
  names: readonly string[];
  number: string | null;
  draft: boolean;
  published: string | null;
  since: string | null;
  /** 它从哪天起算数；没核实是 null。 */
  on: string | null;
  /** 底账自己写明它哪天起被废止。 */
  ended: string | null;
  acts: readonly LawAct[];
  /** 底账的，它还只在库里时写明的。 */
  before: readonly LawAct[];
}
const HAN = /\p{Script=Han}/u;
/** 哪几个机关的，不带国名、省名和上级的部。写的是登它的公报、法规网站，或者只写了政府的，看不出是谁发的。 */
const bodiesOf = (authority: string): ReadonlySet<string> =>
  new Set(
    /公报|信息系统|政府$/u.test(authority)
      ? []
      : authority
          .replace(/（[^）]*）/gu, "")
          .split("、")
          .map((one) => one.replace(/^.*(?:阿根廷|省|部(?!长))(?=.)/u, "")),
  );
/** 西语引用写“Decreto 749/2024”。底账的文号不带种类：法律只写号，别的照官方标题开头那几个字。 */
function citedAs({ instrument, number, title, original_title }: LawListed): string | null {
  if (!number || HAN.test(original_title ?? title) || citationKey(number)) return number;
  if (/(?:法律|法典)$/u.test(instrument ?? "")) return `Ley ${number}`;
  const first = instrumentsIn(original_title ?? "")[0];
  return first?.from === 0 ? citationLabel(first.cited) : null;
}
const HELD: readonly LawStatus[] = ["in_force", "one_project", "expired", "repealed"];
function partyOf({ listed, times, since, acts, twin }: LawEntry, checked: string | null): Party {
  const { place, authority } = listed,
    title = listed.original_title ?? listed.title,
    chinese = HAN.test(title),
    draft = times.kind === "draft";
  return {
    id: listed.id,
    checked,
    seat: `${(place.parent ?? place).code}${issuerProvince(authority) ?? ""}`,
    bodies: bodiesOf(authority),
    title: chinese ? title : title.replace(/\s*\([^()]*\)\s*$/u, ""),
    names: chinese ? ruleNames(title, draft) : [],
    number: citedAs(listed),
    draft,
    published: times.published,
    since,
    on: times.effective ?? (checked || HELD.includes(listed.status) ? times.published : null),
    ended: times.ended,
    acts,
    before: twin?.acts ?? [],
  };
}

/** 各机关的决议、处置令各排各的号，光有号认不准。 */
const NUMBERED_APART: readonly string[] = ["resolucion", "resolucion_conjunta", "disposicion"];
const CODE = String.raw`[(]?\b[a-z]{2,6}-\d{4}-\d+-[^\s()]*[)]?`;
/** 号的后面、机关的前面还会写的：日期、电子文号、同一串里别的号。 */
const BETWEEN = new RegExp(
    String.raw`^(?:[\s,;…]+|[ye]\s+(?=\d|n)|n(?:ros?|°|º|os?)?\.?\s*(?=\d)|${CODE}|\d[\d.]*(?:\s*/\s*\d{2,4})?|(?:del?|de\s+fecha)\s+\d{1,2}\s*[°º]?\s+de\s+[a-z]+\s+(?:del?\s+)?\d{4}|(?:amb[ao]s|tod[ao]s)\b)*`,
    "u",
  ),
  /** “de la ex …”“, dictada por el …”“del registro de la …”“（…”，后面就是机关。 */
  WHOSE =
    /^(?:(?:(?:dictad|emitid|aprobad|expedid)[ao]s?\s+)?por\s+(?:l[ao]s?|el)\s+|(?:del\s+registro\s+)?(?:de\s+l[ao]s?|del?)\s+|[(]\s*)(?:(?:ex|entonces|actual|citad[ao]|referid[ao]|mencionad[ao])[\s-]+)*/u,
  BODY_WORD = String.raw`(?:ministerios?|(?:sub)?secretarias?|direccion|administracion|agencia|ente|comision|consejo|instituto|superintendencia|servicio|autoridad|jefatura|poder|banco|departamento|gobierno|tribunal|unidad|registro)\b`,
  A_BODY = new RegExp(`^${BODY_WORD}`, "u"),
  BODIES = new RegExp(String.raw`\b${BODY_WORD}`, "gu"),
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
    const beside = folded.slice(from, all.find((next) => next.from > from)?.from),
      others = joint ? [...beside.matchAll(BODIES)].flatMap(({ index }) => bodyNamedFirst(beside.slice(index)) ?? []) : [];
    const bodies = new Set([first, ...others].flatMap((one) => [...bodiesOf(one)]));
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
/** 1970 年以后全国的法律都在两万号以上，各省的到不了这么多。 */
const NATIONAL_LAW = 20_000;
/** 税务局这类机关的“一般决议”和普通决议也各排各的号。 */
const isGeneral = (text: string) => /\bgeneral\b/iu.test(text);
function spanish(cited: LawCited, by: Party, near: readonly Party[]): Match[] {
  const { citation } = cited,
    key = citationKey(citation),
    law = key?.kind === "ley";
  const seat = law && Number(key.number) >= NATIONAL_LAW ? "AR" : by.seat;
  return near.flatMap((party) => {
    if (party.seat !== seat || !citesItself(citation, party.title, party.number)) return [];
    if (!key || law) return [{ party, sure: true }];
    if (!NUMBERED_APART.includes(key.kind)) return [{ party, sure: key.year !== null }];
    if (!party.bodies.size) return [];
    const beside = issuersBeside(cited),
      bodies = beside === null ? by.bodies : beside;
    if (!bodies?.size) return [{ party, sure: false }];
    const shared = [...party.bodies].filter((body) => bodies.has(body)).length;
    // 联合发的，几个机关都对得上才算准。
    const sure = shared === party.bodies.size && key.year !== null && isGeneral(citation) === isGeneral(party.number ?? party.title);
    return shared ? [{ party, sure }] : [];
  });
}
function chinese(citation: string, by: Party, near: readonly Party[], first: ReadonlyMap<Party, Party>): Match[] {
  const { number } = chineseCitation(citation),
    behind = citation.match(/》\s*[（(]([^（）()]*)[）)]\s*$/u),
    written = number ? citation : (behind?.[1] ?? null);
  const byNumber: Match[] = [],
    byName: Match[] = [];
  for (const party of near) {
    const own = party.number ? chineseCitation(party.number).number : null;
    if (written && party.number) {
      if (!sameDocument(written, party.number)) continue;
      if (number?.by && own?.by) {
        byNumber.push({ party, sure: true });
        continue;
      }
    }
    // “2026年第12号公告”没写是谁的公告，要名字也一样；引文写了文号、这一份没有文号的，认不准是不是同一年的那份。
    // 不知道哪天公布的，说不准是更早的一份，还是它自己又收了一遍。
    if (party.seat === by.seat && citesItself(behind ? citation.slice(0, behind.index! + 1) : citation, party.title, null))
      byName.push({ party, sure: (!written || !!party.number) && party.published !== null && by.published !== null });
  }
  // 同名的有好几份，光凭名字说不准是哪一份；一份收了几遍的，还是一份。
  const alone = !byNumber.length && new Set(byName.map(({ party }) => first.get(party))).size === 1;
  return [...byNumber, ...byName.map(({ party, sure }) => ({ party, sure: sure && alone }))];
}

const seriesOf = (number: string) => chineseCitation(number).number?.by;
/**
 * 两处各收了一遍的同一份文件：公布的日子差不到一个月，文号一样。文号看不出是谁的、有一处没写文号的，国内的看名字；
 * 阿根廷的标题常常只写机关，不算名字。
 */
function isCopy(a: Party, b: Party): boolean {
  if (a.seat !== b.seat || a.draft !== b.draft || !a.published || !b.published || Math.abs(daysBetween(a.published, b.published)) > 31) return false;
  if (a.number && b.number) {
    if (!sameDocument(a.number, b.number)) return false;
    const kind = citationKey(a.number)?.kind;
    if (kind) return !NUMBERED_APART.includes(kind) || !a.bodies.size || !b.bodies.size || [...a.bodies].some((body) => b.bodies.has(body));
    if (seriesOf(a.number) && seriesOf(b.number)) return true;
  }
  return a.names.some((name) => b.names.includes(name));
}
/** 按文号、按名字找一份文件。 */
function shelf(parties: readonly Party[]) {
  const byKey = new Map<string, Set<Party>>(),
    first = new Map<Party, Party>();
  const under = (keys: readonly string[]) => [...new Set(keys.flatMap((key) => [...(byKey.get(key) ?? [])]))];
  for (const party of parties) {
    const keys = [party.number, party.title, ...(HAN.test(party.title) ? ownNames(party.title) : [])].flatMap((text) => (text ? lookupKeys(text) : []));
    const copy = under(keys).find((other) => isCopy(other, party)),
      kept = copy ? first.get(copy)! : party;
    if ((party.since ?? "") < (kept.since ?? "")) kept.since = party.since;
    first.set(party, kept);
    for (const key of keys) byKey.set(key, (byKey.get(key) ?? new Set()).add(party));
  }
  return {
    /** 同一份收了几遍的，都算头一份的；底账的排在前面。 */
    first,
    /** 这句引用说的是哪几份；它自己和比它公布得还晚的，不会是。 */
    find(cited: LawCited, by: Party): Match[] {
      const { citation } = cited;
      const near = under(lookupKeys(citation)).filter(
        (party) => first.get(party) !== first.get(by) && !(party.published && by.published && party.published > by.published),
      );
      return HAN.test(citation) ? chinese(citation, by, near, first) : spanish(cited, by, near);
    },
  };
}

const yearBefore = (day: string) => `${Number(day.slice(0, 4)) - 1}${day.slice(4)}`;
/** 核对那天以前改过它的，核对时都看过了：只算那天和以后公布的，和近一年公布、那天和以后才收到的。同一天分不出先后，算新的。 */
function isNews(checked: string, { published, since }: Party): boolean {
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

/** checkedOn 给底账的文件逐条对过原文那天，库里的是 null；idOf 把并进底账的编号换成底账的。 */
export function relate(entries: readonly LawEntry[], checkedOn: (id: string) => string | null, idOf: (id: string) => string): Relations {
  const parties = entries.map((entry) => partyOf(entry, checkedOn(entry.listed.id)));
  const byId = new Map(parties.map((party) => [party.id, party]));
  const { first, find } = shelf(parties);
  const matches = (one: LawCited, by: Party): Match[] => {
    const known = one.target && byId.get(idOf(one.target));
    return known ? (known === by ? [] : [{ party: known, sure: true }]) : find(one, by);
  };
  const later = new Map<string, Later>(),
    near = new Map<string, Set<string>>(),
    fresh = new Map<string, Set<string>>(),
    told = new Map<string, Set<string>>();
  const link = (links: Map<string, Set<string>>, from: Party, to: Party) => links.set(from.id, (links.get(from.id) ?? new Set()).add(first.get(to)!.id));
  const relatedTo = (one: Party, other: Party) => {
    link(near, one, other);
    link(near, other, one);
  };

  const ends = new Map<Party, { by: Party; on: string | null }[]>(),
    amends = new Map<Party, Map<Party, (string | null)[]>>();
  for (const said of parties)
    for (const act of [...said.acts, ...said.before])
      for (const { party, sure } of matches(act, said)) {
        const by = first.get(said)!,
          whole = act.relation === "repeals" && (act.clause === null || act.clause === AS_WRITTEN);
        // 底账里谁改了谁，底账自己逐条写着。
        const settled = party.checked !== null && (by.checked !== null || !isNews(party.checked, by));
        if (sure) relatedTo(said, party);
        if (party.draft || !(sure || whole)) continue;
        if (said.before.includes(act)) link(told, said, party);
        if (settled) continue;
        if (party.checked !== null) link(fresh, party, by);
        if (whole) {
          const on = sure && act.clause === null ? said.on : null;
          // 底账自己写明哪天起废止的照底账，除非新来的认得准、还更早。
          if (party.ended === null || (on !== null && on < party.ended)) ends.set(party, [...(ends.get(party) ?? []), { by, on }]);
        } else {
          const own = amends.get(party) ?? new Map<Party, (string | null)[]>();
          amends.set(party, own.set(by, [...(own.get(by) ?? []), act.clause]));
        }
      }
  for (const party of new Set([...ends.keys(), ...amends.keys()])) {
    const [end] = (ends.get(party) ?? []).sort((a, b) => (a.on ?? "9999").localeCompare(b.on ?? "9999") || newestFirst(a.by, b.by));
    later.set(party.id, {
      ended: end ? { by: end.by.id, on: end.on } : null,
      amended: [...(amends.get(party) ?? [])]
        .filter(([by]) => by !== end?.by)
        .sort(([a], [b]) => newestFirst(a, b))
        .map(([by, clauses]) => ({ by: by.id, clause: briefly(clauses) })),
      final: null,
    });
  }

  const formal = Map.groupBy(
    parties.flatMap((party) => (party.draft ? [] : party.names.map((name) => ({ name, party })))),
    ({ name }) => name,
  );
  for (const draft of parties.filter((party) => party.draft)) {
    const same = draft.names.map((name) => (formal.get(name) ?? []).flatMap(({ party }) => (party.seat === draft.seat ? [party] : [])));
    for (const party of same.flat()) relatedTo(draft, party);
    // 后来公布的是它的正式文本，早先公布的是它打算改的那一份。几份一起征求意见的，都公布了才算，写最后公布的那一份。
    const issued = same.map((parties) =>
      parties
        .filter(({ published }) => draft.published && published && published > draft.published)
        .sort(newestFirst)
        .at(-1),
    );
    const [last] = issued.flatMap((party) => party ?? []).sort(newestFirst);
    if (!last || issued.includes(undefined)) continue;
    const final = first.get(last)!;
    later.set(draft.id, { ended: null, amended: [], final: final.id });
    link(told, final, draft);
    if (draft.checked !== null && final.checked === null && isNews(draft.checked, final)) link(fresh, draft, final);
  }
  return {
    later,
    near,
    fresh,
    told,
    cited: (id, one) => {
      const by = byId.get(id),
        sure = by ? matches(one, by).filter((match) => match.sure) : [];
      // 同一份收了两遍的，给逐条对过的那一份。
      return (sure.find(({ party }) => party.checked !== null) ?? sure[0])?.party.id;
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
