// One alias index for reader search and for 全部矿业动态 / 精选 filters.
// A country, mineral or company hits when the stored tag says so, or when the title,
// summary, source name or display tags (publications.search_text) say so.
// Full article bodies are not a filter hit. Withdrawn and ineligible rows stay out
// because every caller still applies its own visibility condition.
import { COUNTRY_ALIASES, JURISDICTIONS, jurisdictionDescendants } from "@amp/industry/jurisdictions";
import { ENTITIES, MINERAL_TAGS, TAG_SYNONYMS } from "@amp/industry/taxonomy";
import { storedCaseLike } from "./read-predicates.ts";
const FOLD_DROP = /[\s（）()【】[\]「」『』·・,，.。\-‐‑–—_/]/g;
const SHORT_LATIN = new Set(["drc", "uk", "eu", "un"]);
/** Single-character minerals that also sit inside unrelated words. Strip those words, then look. */
// Everyday words that contain a one-character metal name. Without them, choosing 金 also showed stories whose
// Chinese copy only said 现金 or 金额 (TASK-0592: the 2026-11-08 filter audit found 435 such 金 hits).
const CHAR_GUARDS: Record<string, string[]> = {
  金: [
    ..."刚果（金） 刚果(金) 金属 资金 基金 紫金".split(" "),
    // money
    ..."现金 金额 金融 美金 租金 奖金 薪金 押金 保证金 本金 赔偿金 补偿金 罚金 违约金 佣金 定金 订金 年金 养老金 退休金 公积金 准备金 税金 股金 补助金 奖学金 金钱 金主".split(
      " ",
    ),
    // other words, places and companies (中金黄金 still reads 黄金 once 中金 is removed)
    ..."合金 冶金 五金 白金 金砖 金牌 金银铜牌 金奖 金色 金字塔 金三角 金秋 黄金周 黄金时期 金沙萨 金边 金山 金川 金诚信 金钼 金风 中金公司 中金".split(" "),
    // diamond (TASK-0604: 金刚石钻探 is diamond drilling, Codex found it under 金 on 2026-11-10)
    ..."金刚石 金刚钻 金刚砂".split(" "),
  ],
  银: "银行 美银 银团 银河 银川 银联 银保监 金银铜牌".split(" "),
  铁: "地铁 铁路 高铁 铁道 铁塔 钛铁矿".split(" "),
  锡: ["无锡"],
  // Only the medal sense. 铜牌价 (copper price board) and 阴极铜牌号 (copper grade) are copper (TASK-0604, Codex #406 P2).
  铜: "获铜牌 获得铜牌 夺铜牌 夺得铜牌 摘铜 枚铜牌 铜牌得主 铜牌榜 金银铜牌".split(" "),
  铅: ["铅笔"],
};
const MINERAL_ENGLISH: Record<string, string[]> = {
  铜: ["copper"],
  金: ["gold"],
  银: ["silver"],
  锌: ["zinc"],
  // Bare "lead" is the English verb. Only the metal phrase counts; 铅 and 铅锭 still match the Chinese name.
  铅: ["lead metal"],
  锂: ["lithium"],
  镍: ["nickel"],
  钴: ["cobalt"],
  钼: ["molybdenum"],
  铁矿石: ["iron ore"],
  铁: ["iron"],
  铝土矿: ["bauxite"],
  铝: ["aluminium", "aluminum"],
  稀土: ["rare earth", "rare earths"],
  钨: ["tungsten"],
  锑: ["antimony"],
  锡: ["tin"],
  锰: ["manganese"],
  铬: ["chromium"],
  铂族金属: ["platinum", "palladium", "pgm"],
};

export type MentionKind = "country" | "mineral" | "company";
type Needle = { kind: "like" | "latin" | "guarded"; text: string; blockers: string[] };
export type Mention = { kind: MentionKind; id: string; label: string; needles: Needle[]; aliases: string[] };

type Draft = { kind: MentionKind; id: string; label: string; aliases: Set<string> };

export function foldMention(value: string): string {
  return value.toLowerCase().replace(FOLD_DROP, "");
}

function unescapeLike(value: string) {
  return value.replace(/\\([\\%_])/g, "$1");
}

function likePattern(value: string) {
  return `%${value.toLowerCase().replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
}

function escapeReg(value: string) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function usable(alias: string, kind: MentionKind, id: string) {
  const text = alias.trim();
  if (!text) return false;
  if (/[\u3400-\u9fff]/.test(text)) return [...text].length >= 2 || (kind === "mineral" && text === id);
  const compact = text.toLowerCase().replace(/[^a-z0-9]/g, "");
  return compact.length >= 3 || SHORT_LATIN.has(compact);
}

function addAlias(draft: Draft, alias: string) {
  if (usable(alias, draft.kind, draft.id)) draft.aliases.add(alias.trim());
}

const drafts: Draft[] = [];
const countryById = new Map<string, Draft>();
const countryByName = new Map<string, Draft>();
for (const row of JURISDICTIONS) {
  const draft: Draft = { kind: "country", id: row.id, label: row.name_zh, aliases: new Set() };
  addAlias(draft, row.name_zh);
  addAlias(draft, row.name_en);
  if (row.kind === "subdivision") addAlias(draft, row.name_zh.replace(/(?:省|(?:维吾尔)?自治区)$/, ""));
  if (row.kind === "organization") addAlias(draft, row.id);
  for (const extra of COUNTRY_ALIASES[row.id] ?? []) addAlias(draft, extra);
  drafts.push(draft);
  countryById.set(row.id, draft);
  countryByName.set(row.name_zh, draft);
}
const mineralByName = new Map<string, Draft>();
for (const name of MINERAL_TAGS) {
  const draft: Draft = { kind: "mineral", id: name, label: name, aliases: new Set() };
  addAlias(draft, name);
  for (const extra of MINERAL_ENGLISH[name] ?? []) addAlias(draft, extra);
  drafts.push(draft);
  mineralByName.set(name, draft);
}
const companyById = new Map<string, Draft>();
const companyByName = new Map<string, Draft>();
for (const [id, entity] of Object.entries(ENTITIES)) {
  const draft: Draft = { kind: "company", id, label: entity.displayTag ?? entity.name, aliases: new Set() };
  addAlias(draft, entity.name);
  if (entity.displayTag) addAlias(draft, entity.displayTag);
  for (const alias of entity.aliases) addAlias(draft, alias);
  drafts.push(draft);
  companyById.set(id, draft);
  if (entity.displayTag) companyByName.set(entity.displayTag, draft);
  companyByName.set(entity.name, draft);
}
for (const [from, to] of Object.entries(TAG_SYNONYMS)) {
  const draft = countryByName.get(to) ?? mineralByName.get(to) ?? companyByName.get(to);
  if (draft) addAlias(draft, from);
}

function blockersFor(draft: Draft, alias: string) {
  const blockers = new Set(CHAR_GUARDS[alias] ?? []);
  if ([...alias].length < 2 || isLatin(alias)) return [...blockers];
  for (const other of drafts) {
    if (other === draft) continue;
    for (const name of other.aliases) {
      if (name.length <= alias.length || !name.includes(alias)) continue;
      const at = name.indexOf(alias);
      // 蒙古 is a suffix of 内蒙古 and still must not match. A mineral word only
      // gets that treatment when it sits inside another name, so 金矿 does not
      // fire on 紫金矿业, while 黄金 at the end of 山东黄金 still counts.
      const internal = at > 0 && at + [...alias].length < [...name].length;
      if (draft.kind === "country" || internal) blockers.add(name);
    }
  }
  return [...blockers];
}

function isLatin(alias: string) {
  return !/[\u3400-\u9fff]/.test(alias);
}

const mentions: Mention[] = drafts.map((draft) => {
  const aliases = [...draft.aliases];
  const needles: Needle[] = aliases.map((alias) => {
    const blockers = blockersFor(draft, alias);
    if (blockers.length > 0 && !isLatin(alias)) return { kind: "guarded", text: alias, blockers };
    if (isLatin(alias)) return { kind: "latin", text: alias, blockers: [] };
    return { kind: "like", text: alias, blockers: [] };
  });
  return { kind: draft.kind, id: draft.id, label: draft.label, needles, aliases };
});

const byExact = new Map<string, Mention>();
const byFold = new Map<string, Mention | null>();
function indexAlias(mention: Mention, alias: string) {
  const key = alias.toLowerCase();
  const previous = byExact.get(key);
  if (!previous) byExact.set(key, mention);
  else if (previous !== mention) byExact.set(key, previous);
  const folded = foldMention(alias);
  if (!folded) return;
  const existing = byFold.get(folded);
  if (existing === undefined) byFold.set(folded, mention);
  else if (existing !== mention) byFold.set(folded, null);
}
for (const mention of mentions) {
  byExact.set(mention.label, mention);
  byExact.set(`entity:${mention.id}`, mention);
  for (const alias of mention.aliases) indexAlias(mention, alias);
}

/** Every company and mineral the filters know (for the filter-hit audit, TASK-0589). */
export function filterMentions(): readonly Mention[] {
  return mentions.filter((m) => m.kind !== "country");
}

/**
 * The companies and minerals whose filter shows an item: a stored tag (the label, or entity:id for a company) or an
 * alias hit in its search text, as tagCondition and topicCondition read it.
 */
export function filterHits(tags: readonly string[], searchText: string): Mention[] {
  return filterMentions().filter((m) => tags.includes(m.label) || tags.includes(`entity:${m.id}`) || textHits(searchText, m.needles));
}

export function mentionByTag(tag: string): Mention | null {
  const exact = byExact.get(tag) ?? byExact.get(tag.toLowerCase());
  if (exact) return exact;
  return byFold.get(foldMention(tag)) ?? null;
}

export function mentionByFold(folded: string): Mention | null {
  if (!folded) return null;
  return byFold.get(folded) ?? null;
}

/**
 * Looks for a name in a text that is already in lower case. What depends on the name alone is worked out here, so a
 * name asked about many texts is prepared once.
 */
function finder({ kind, text, blockers }: Needle): (hay: string) => boolean {
  const name = text.toLowerCase();
  if (kind === "latin") {
    const word = new RegExp(`(^|[^a-z0-9])${escapeReg(name)}([^a-z0-9]|$)`);
    return (hay) => word.test(hay);
  }
  const cut = [...blockers].sort((a, b) => b.length - a.length).map((blocker) => blocker.toLowerCase());
  // Cutting blockers out adds no character: a text without the name's first one cannot match.
  return (hay) => hay.includes(name.charAt(0)) && cut.reduce((left, blocker) => left.replaceAll(blocker, ""), hay).includes(name);
}

export function textHits(searchText: string, needles: Needle[]): boolean {
  if (!searchText) return false;
  const hay = searchText.toLowerCase();
  return needles.some((needle) => finder(needle)(hay));
}

/** Only a single-country topic changes geography scope; mixed business/company topics keep their meanings. */
export function topicJurisdiction(topicTags: string[] | null | undefined): string | null {
  const mention = topicTags?.length === 1 ? mentionByTag(topicTags[0]!) : null;
  return mention?.kind === "country" && JURISDICTIONS.some((row) => row.id === mention.id && row.kind === "country") ? mention.id : null;
}

/** Whether a report is in a topic, by its tags, its search text in lower case and its places. */
export type TopicMatcher = (tags: string[], searchText: string, jurisdictions: string[] | null) => boolean;
/** Made once per topic: the counts put every report to every topic, too often to look the topic's names up each time. */
export function topicMatcher(topicTags: string[]): TopicMatcher {
  const country = topicJurisdiction(topicTags);
  if (country) {
    const codes = jurisdictionDescendants(country);
    return (_tags, _searchText, jurisdictions) => codes.some((code) => jurisdictions?.includes(code));
  }
  const names = topicTags.flatMap((tag) => mentionByTag(tag)?.needles ?? []).map(finder);
  return (tags, searchText) => topicTags.some((tag) => tags.includes(tag)) || names.some((named) => named(searchText));
}

function preferredAliases(mention: Mention) {
  return [...mention.aliases].sort((a, b) => Number(isLatin(a)) - Number(isLatin(b)) || a.length - b.length).slice(0, 12);
}

function foldMap(value: string) {
  const map: number[] = [];
  for (let i = 0; i < value.length; i++) if (!/[\s（）()【】[\]「」『』·・,，.。\-‐‑–—_/]/.test(value[i]!)) map.push(i);
  return map;
}

/** "刚果金矿业部" also has to hit a title written "刚果（金）矿业部". Latin aliases only match a whole term. */
function rewriteTerm(term: string): string[] {
  const folded = foldMention(term);
  const map = foldMap(term);
  let best: { mention: Mention; start: number; length: number } | null = null;
  for (const mention of mentions) {
    for (const alias of mention.aliases) {
      if (isLatin(alias)) continue;
      const key = foldMention(alias);
      if (key.length < 2 || key.length >= folded.length) continue;
      const at = folded.indexOf(key);
      if (at < 0) continue;
      if (!best || key.length > best.length) best = { mention, start: at, length: key.length };
    }
  }
  if (!best) return [];
  const start = map[best.start] ?? 0;
  const end = map[best.start + best.length] ?? term.length;
  const prefix = term.slice(0, start);
  const suffix = term.slice(end);
  return [...new Set([term, ...preferredAliases(best.mention).map((alias) => prefix + alias + suffix)])];
}

export function termExpands(term: string) {
  const plain = unescapeLike(term);
  if (mentionByFold(foldMention(plain))) return true;
  return rewriteTerm(plain).length > 1;
}

/** Bound pattern values for fixed SQL predicates; preserves the existing alias and guarded-character rules. */
export interface TextMatchValues {
  active: boolean;
  /** Lower-cased LIKE patterns, compared with LIKE once storedCaseLike() holds and with ILIKE (ilikes) until then. */
  likes: string[];
  ilikes: string[];
  latin: string[];
  /**
   * A LIKE pattern per Latin needle that every text its expression matches contains: the needle itself once
   * storedCaseLike() holds, "%" before then.
   */
  latinLikes: string[];
  guardRemovals: string[];
  guardLikes: string[];
  /**
   * A LIKE pattern for the first character of each guarded needle: every text the needle matches contains it. Before
   * storedCaseLike() holds it is "%", which every text matches, since a case-sensitive LIKE could skip an ILIKE match.
   */
  guardFirsts: string[];
  hasGuards: boolean;
  /** storedCaseLike() when these values were made: the text left once blockers are cut is then compared with LIKE. */
  caseLike: boolean;
  bodyPrefix: string | null;
  /**
   * LIKE patterns of which every text this matches contains at least one, for the trigram indexes to narrow the rows
   * read before the exact match runs: the like and Latin needles themselves, lower-cased like the stored text. Null
   * when no such set is known: a guarded needle can match only once its blockers are cut out of the text, a needle
   * shorter than a trigram cannot narrow an index lookup, and before storedCaseLike() holds a case-sensitive LIKE could
   * drop a text that ILIKE matches.
   */
  contains: string[] | null;
}
function containsPatterns(needles: Needle[]) {
  return storedCaseLike() && needles.length && needles.every((n) => n.kind !== "guarded" && [...n.text.trim()].length >= 3)
    ? needles.map((n) => likePattern(n.text))
    : null;
}
function likeValues(patterns: string[]): { likes: string[]; ilikes: string[] } {
  const none: string[] = [];
  return storedCaseLike() ? { likes: patterns, ilikes: none } : { likes: none, ilikes: patterns };
}
function needleValues(needles: Needle[]): TextMatchValues {
  return {
    active: needles.length > 0,
    contains: containsPatterns(needles),
    bodyPrefix: null,
    ...likeValues(needles.filter((n) => n.kind === "like").map((n) => likePattern(n.text))),
    latin: needles.filter((n) => n.kind === "latin").map((n) => `(^|[^a-z0-9])${escapeReg(n.text.toLowerCase())}([^a-z0-9]|$)`),
    latinLikes: needles.filter((n) => n.kind === "latin").map((n) => (storedCaseLike() ? likePattern(n.text) : "%")),
    guardRemovals: needles
      .filter((n) => n.kind === "guarded")
      .map((n) =>
        [...n.blockers]
          .sort((a, b) => b.length - a.length)
          .map(escapeReg)
          .join("|"),
      ),
    guardLikes: needles.filter((n) => n.kind === "guarded").map((n) => likePattern(n.text)),
    guardFirsts: needles.filter((n) => n.kind === "guarded").map((n) => (storedCaseLike() ? likePattern([...n.text.toLowerCase()][0] ?? "") : "%")),
    hasGuards: needles.some((n) => n.kind === "guarded"),
    caseLike: storedCaseLike(),
  };
}
export function readMatcherValues(tag: string | null | undefined, topicTags: string[] | null | undefined, codes: string[], terms: string[], topicRecipe = "") {
  const tagMention = tag ? mentionByTag(tag) : null;
  const country = topicJurisdiction(topicTags);
  const labels = codes.flatMap((code) => countryById.get(code)?.label ?? []);
  const termValues = terms.map((term) => {
    const plain = unescapeLike(term),
      exact = mentionByFold(foldMention(plain));
    if (exact) return needleValues(exact.needles);
    const forms = rewriteTerm(plain);
    const texts = forms.length > 1 ? forms : [plain];
    return {
      ...needleValues([]),
      active: true,
      ...likeValues(texts.map(likePattern)),
      contains: containsPatterns(texts.map((text) => ({ kind: "like", text, blockers: [] }))),
      bodyPrefix: /^[a-z0-9]+$/.test(plain) ? `(^|[^a-z0-9])${plain}` : null,
    };
  });
  return {
    tagTags: tag ? (tagMention?.kind === "company" ? [tagMention.label, `entity:${tagMention.id}`] : [tag]) : null,
    tagText: needleValues(tagMention?.needles ?? []),
    topicTags: topicTags?.length ? topicTags : null,
    topicJurisdiction: country,
    topicJurisdictionCodes: jurisdictionDescendants(country ?? ""),
    topicRecipe,
    topicText: needleValues((topicTags ?? []).flatMap((label) => mentionByTag(label)?.needles ?? [])),
    jurisdictionTags: labels,
    jurisdictionText: needleValues(labels.flatMap((label) => mentionByTag(label)?.needles ?? [])),
    term0: termValues[0] ?? needleValues([]),
    term1: termValues[1] ?? needleValues([]),
    term2: termValues[2] ?? needleValues([]),
    term3: termValues[3] ?? needleValues([]),
    term4: termValues[4] ?? needleValues([]),
    term5: termValues[5] ?? needleValues([]),
  };
}
export type ReadMatcherValues = ReturnType<typeof readMatcherValues>;

/** Literal LIKE terms used for the established ranking weights; matching still expands aliases separately. */
export function searchScoreValues(terms: string[]) {
  const patterns = terms.map((term) => `%${term}%`);
  return {
    term0: patterns[0] ?? null,
    term1: patterns[1] ?? null,
    term2: patterns[2] ?? null,
    term3: patterns[3] ?? null,
    term4: patterns[4] ?? null,
    term5: patterns[5] ?? null,
  };
}
export type SearchScoreValues = ReturnType<typeof searchScoreValues>;
