// Which companies an article names, found without a model. Latin spellings match whole words, longest first, so
// "Proyecto Riotinto" is not Rio Tinto, "southern Copperbelt" is not Southern Copper and a longer registered name
// wins over its prefix. Chinese spellings match as substrings, and for the companies the identity lexicon guards
// (industry/taxonomy.ts) a Chinese hit only counts where the lexicon also matches a Han character, so 大力拓展 is
// not 力拓. The lexicon's Latin alternatives are not used: as plain regexes they match "Vale lembrar" and
// "Former Barrick executive", which the scope rules and passing patterns below exist to tell apart.
// Mines, projects and smelters (kind asset) are found the same way, with two rules of their own: a mine word right
// beside a doubtful spelling settles it (mina Candelaria, Spence铜矿), and a company word right after any spelling
// makes it a company's name, not the asset (Marimaca Copper Corp).
import { createHash } from "node:crypto";
import { IDENTITY_LEXICON } from "@amp/industry/taxonomy";
import type { AliasScope, EntityLink, EntityRow, RelationRow, StatementRow } from "./model.ts";
import { aliasKey, hasHan, lookupKey, tokenize } from "./normalize.ts";

/** Names the linker's rules; stored with every link it writes. Change it when linkText decides differently. */
export const LINKER_VERSION = "entity-linker-v2";

interface AliasEntry {
  entityId: string;
  asset: boolean;
  scope: AliasScope;
  caseSensitive: boolean;
  /** Latin aliases: the folded words and the words as written. */
  keys: readonly string[];
  raws: readonly string[];
  /** A full stop the spelling ends with (Vale S.A.): taken into the hit when the text has it, so none is left over. */
  tail: string;
  /** Chinese aliases: the pattern that finds them, and the lexicon entry whose Han matches must confirm a hit. */
  han: RegExp | null;
  guard: string | null;
}

export interface EntityIndex {
  /** Active entities that are not merged away, by id. */
  readonly entities: ReadonlyMap<string, EntityRow>;
  /** The active entity an id stands for after merges; null for unknown or retired ids. */
  resolve(id: string): string | null;
  readonly latin: ReadonlyMap<string, readonly AliasEntry[]>;
  readonly han: readonly AliasEntry[];
  readonly tickers: ReadonlyArray<{ entityId: string; pattern: RegExp }>;
  readonly domains: ReadonlyArray<{ entityId: string; domain: string }>;
  readonly owners: ReadonlyMap<string, string>;
  /** `lookupKey` of every spelling and name → the entities it may stand for. */
  readonly lookup: ReadonlyMap<string, ReadonlySet<string>>;
  /** The asset an asset is a part of (Josemaría → Vicuña), both as active ids. */
  readonly partOf: ReadonlyMap<string, string>;
  /** Names the asset rules and every spelling and part-of row they ran on: equal strings give equal answers. */
  readonly assetVersion: string;
}

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const globalOf = (pattern: RegExp) => new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
const LEXICON = new Map(IDENTITY_LEXICON.map((entry) => [entry.id, entry.patterns.map(globalOf)]));

/** The stretches of `text` where the lexicon of `entityId` matches something that contains a Han character. */
function lexiconHanSpans(entityId: string, text: string): Array<[number, number]> {
  return (LEXICON.get(entityId) ?? []).flatMap((pattern) =>
    [...text.matchAll(pattern)].filter((m) => hasHan(m[0])).map((m): [number, number] => [m.index, m.index + m[0].length]),
  );
}

/** Whether a Chinese spelling is one the entity's lexicon recognises, so its hits are checked against the lexicon. */
export function guardedByLexicon(entityId: string, value: string): boolean {
  return hasHan(value) && lexiconHanSpans(entityId, value).length > 0;
}

/** A Chinese alias as a pattern: the separators aliasKey drops may appear between its Han characters. */
function hanPattern(value: string): RegExp {
  const chars = [...aliasKey(value)];
  const body = chars.map((c, i) => escapeRegExp(c) + (i < chars.length - 1 && hasHan(c) && hasHan(chars[i + 1]!) ? "[\\s\\-·・]?" : "")).join("");
  const before = /[\p{L}\p{N}]/u.test(chars[0]!) && !hasHan(chars[0]!) ? "(?<![A-Za-z0-9])" : "";
  const after = /[\p{L}\p{N}]/u.test(chars.at(-1)!) && !hasHan(chars.at(-1)!) ? "(?![A-Za-z0-9])" : "";
  return new RegExp(`${before}${body}${after}`, "gi");
}

function tickerPattern(value: string): RegExp | null {
  const m = /^([A-Z]+)\s*:\s*([A-Z0-9.]+)$/.exec(value.trim());
  return m ? new RegExp(`\\b${escapeRegExp(m[1]!)}\\s*[:：]\\s*${escapeRegExp(m[2]!)}(?![A-Za-z0-9])`, "g") : null;
}

// Words that name a mine, project or plant, right beside a spelling. Metals and pit words may stand between.
const METAL =
  "(?:copper|gold|silver|lithium|iron(?: ore)?|nickel|cobalt|zinc|lead|tin|tungsten|uranium|bauxite|coal|graphite|platinum|palladium|pgm|rare earths?|manganese|molybdenum|potash|phosphate|mineral sands|polymetallic|cobre|oro|plata|litio|hierro|n[ií]quel|zinc|plomo|esta[ñn]o|uranio|carb[óo]n|ouro|prata|l[íi]tio|min[ée]rio de ferro|cuivre|or|fer)";
const MINE_WORD_BEFORE = new RegExp(
  `(?<![A-Za-zÀ-ɏ0-9])(?:minas?|minera|proyecto|projeto|projet|project|yacimiento|faena|tajo|rajo|mine|unidad|fundici[óo]n|refiner[íi]a|planta|salar|dep[óo]sito|jazida|gisement)(?:\\s+(?:minero|minera|cupr[íi]fero|aur[íi]fero))?(?:\\s+(?:de|do|d['’]))?(?:\\s+${METAL})?(?:\\s+(?:y|e|and|et)\\s+${METAL})?(?:\\s+(?:de|do|da|del|of))?\\s+["“'‘«]?$`,
  "iu",
);
const MINE_WORD_AFTER = new RegExp(
  `^["”'’»]?(?:['’]s)?\\s*(?:[（(][^（()）]{1,40}[）)]\\s*)?(?:(?:(?:open[- ]?(?:pit|cut)|underground|flagship|high[- ]grade|giant|${METAL})(?:\\s*[-/,–]\\s*|\\s+)(?:and\\s+)?){0,4}(?:mines?|projects?|deposits?|smelter|refinery|operations?|pit|concentrator|tailings|orebody|steelworks|mill)(?![A-Za-zÀ-ɏ0-9])|(?:的|旗下|大型|露天|地下|高品位|世界级|多金属|伴生|斑岩|硬岩|砂岩|稀土|石墨|铂族|金属|铝土|钾肥|[铜金银锂铁镍钴锌铅锡钨铀钛钼锰铂钯煤铌钽锑铬盐磷-]){0,6}(?:矿(?!业|产|石|价|企)|项目|冶炼厂|精炼厂|炼厂|盐湖|选厂|选矿厂|尾矿|钢厂|铝厂))`,
  "iu",
);
/**
 * Right after a spelling and with no mine word to follow, these make the whole a company's name: Marimaca Copper Corp,
 * Lobo Marte矿业. Case matters: "mining" in running text says nothing.
 */
const COMPANY_WORD_AFTER =
  /^(?:\s+(?:Copper|Gold|Silver|Lithium|Nickel|Iron|Zinc|Uranium|Platinum|Metals?|Minerals?|Mining|Resources|Exploration|Holdings|Corp|Corporation|Inc|Ltd|Limited|Plc|PLC|plc)(?![A-Za-z])|(?:矿业|铝业|资源(?!量)|矿产(?!资源量|量)|金属(?!量)|集团|股份|控股))/;

/** What the text around an asset's spelling says: a company's name, a mine or plant, or nothing. */
function assetContext(text: string, start: number, end: number): "company" | "mine" | null {
  const after = text.slice(end, end + 90);
  if (MINE_WORD_AFTER.test(after)) return "mine";
  if (COMPANY_WORD_AFTER.test(after)) return "company";
  return MINE_WORD_BEFORE.test(text.slice(Math.max(0, start - 60), start)) ? "mine" : null;
}

/** The rules that decide which assets a text names (assets.ts, assetContext); change it when they do. */
const ASSET_RULES = "entity-assets-v1";

/** The active entity an id stands for after merges; null for unknown or retired ids. */
export function mergeResolver(entities: ReadonlyArray<Pick<EntityRow, "id" | "status" | "mergedInto">>): (id: string) => string | null {
  const rows = new Map(entities.map((row) => [row.id, row]));
  return (id) => {
    let row = rows.get(id);
    // Follow merge pointers; a chain longer than the table is a cycle.
    for (let steps = 0; row?.mergedInto && steps <= rows.size; steps++) row = rows.get(row.mergedInto);
    return row && !row.mergedInto && row.status === "active" ? row.id : null;
  };
}

/** `relations` are the ones that hold now (relations.ts currentRelations); only part_of is read here. */
export function buildIndex(
  entities: readonly EntityRow[],
  statements: readonly StatementRow[],
  relations: ReadonlyArray<Pick<RelationRow, "entityId" | "kind" | "targetId">> = [],
): EntityIndex {
  const resolve = mergeResolver(entities);
  const active = new Map(entities.flatMap((row) => (resolve(row.id) === row.id ? [[row.id, row] as const] : [])));

  const latin = new Map<string, AliasEntry[]>();
  const han: AliasEntry[] = [];
  const tickers: Array<{ entityId: string; pattern: RegExp }> = [];
  const domains: Array<{ entityId: string; domain: string }> = [];
  const owners = new Map<string, string>();
  const lookup = new Map<string, Set<string>>();
  const spelled: unknown[][] = [];
  const remember = (spelling: string, entityId: string) => {
    const key = lookupKey(spelling);
    if (!key) return;
    if (!lookup.has(key)) lookup.set(key, new Set());
    lookup.get(key)!.add(entityId);
  };
  // A merged entity's names stay findable and answer with the winner.
  for (const row of entities) {
    const target = resolve(row.id);
    if (!target) continue;
    remember(row.nameOriginal, target);
    if (row.nameZh) remember(row.nameZh, target);
  }

  for (const statement of statements) {
    const target = statement.status === "active" ? resolve(statement.entityId) : null;
    if (!target) continue;
    const asset = active.get(target)!.kind === "asset";
    // A company's names count too: a mine's name inside one is the company's (findHits).
    if (statement.property === "alias" || statement.property === "ticker")
      spelled.push([asset, target, statement.property, statement.value, statement.scope, statement.caseSensitive]);
    if (statement.property === "alias") {
      remember(statement.value, target);
      const scope = statement.scope ?? "text";
      if (scope === "lookup") continue;
      if (hasHan(statement.value)) {
        const guard = LEXICON.has(statement.entityId) && guardedByLexicon(statement.entityId, statement.value) ? statement.entityId : null;
        han.push({ entityId: target, asset, scope, caseSensitive: false, keys: [], raws: [], tail: "", han: hanPattern(statement.value), guard });
        continue;
      }
      const words = tokenize(statement.value);
      if (!words.length) continue;
      const entry = {
        entityId: target,
        asset,
        scope,
        caseSensitive: statement.caseSensitive,
        keys: words.map((w) => w.key),
        raws: words.map((w) => w.raw),
        tail: /^\.?/.exec(statement.value.slice(words.at(-1)!.end).trim())![0],
        han: null,
        guard: null,
      };
      const first = entry.keys[0]!;
      if (!latin.has(first)) latin.set(first, []);
      latin.get(first)!.push(entry);
    } else if (statement.property === "ticker") {
      const pattern = tickerPattern(statement.value);
      if (pattern) tickers.push({ entityId: target, pattern });
      remember(statement.value.split(":").at(-1)!, target);
    } else if (statement.property === "domain") {
      domains.push({
        entityId: target,
        domain: statement.value
          .trim()
          .toLowerCase()
          .replace(/^www\./, ""),
      });
    } else if (statement.property === "source_owner") {
      owners.set(aliasKey(statement.value), target);
    }
  }
  const partOf = new Map<string, string>();
  for (const relation of relations) {
    if (relation.kind !== "part_of" || !relation.targetId) continue;
    const part = resolve(relation.entityId);
    const whole = resolve(relation.targetId);
    if (part && whole && part !== whole) partOf.set(part, whole);
  }
  const parts = [...partOf].map(([part, whole]) => [part, whole]);
  const signature = JSON.stringify([...spelled, ...parts].map((row) => JSON.stringify(row)).sort());
  const assetVersion = `${ASSET_RULES}:${createHash("sha256").update(signature).digest("hex").slice(0, 12)}`;
  return { entities: active, resolve, latin, han, tickers, domains, owners, lookup, partOf, assetVersion };
}

export interface Hit {
  entityId: string;
  /** The spelling as written in the text. */
  alias: string;
  start: number;
  end: number;
  /** A ticker hit is a qualified listing symbol: as strong as a `text` alias, and never rewritten. */
  scope: "text" | "anchored" | "ticker";
}

// Between the words of one name: a space, hyphen, dot or apostrophe, nothing else ("Rio, Tinto" is two words).
const NAME_GAP = /^[\s\-‐‑‒–—.'’·・]{1,3}$/;

/**
 * Every spelling of a known entity in `text`, overlaps settled longest first, among assets and among the rest apart
 * (so an asset hit may contain a company hit). `lookup` aliases never match;
 * `anchored` hits are returned and the caller decides whether the article anchors them.
 */
export function findHits(index: EntityIndex, text: string): Hit[] {
  const found: Hit[] = [];
  const words = tokenize(text);
  for (let i = 0; i < words.length; i++) {
    for (const entry of index.latin.get(words[i]!.key) ?? []) {
      const n = entry.keys.length;
      if (i + n > words.length) continue;
      let same = true;
      for (let j = 0; j < n && same; j++) {
        const word = words[i + j]!;
        same =
          word.key === entry.keys[j] &&
          (!entry.caseSensitive || word.raw.normalize("NFKC") === entry.raws[j]) &&
          (j === 0 || NAME_GAP.test(text.slice(words[i + j - 1]!.end, word.start)));
      }
      if (!same) continue;
      const start = words[i]!.start;
      const end = words[i + n - 1]!.end + (entry.tail && text.startsWith(entry.tail, words[i + n - 1]!.end) ? entry.tail.length : 0);
      const scope = entry.scope === "anchored" ? "anchored" : "text";
      const context = entry.asset ? assetContext(text, start, end) : null;
      if (context === "company") continue;
      found.push({ entityId: entry.entityId, alias: text.slice(start, end), start, end, scope: context === "mine" ? "text" : scope });
    }
  }
  const guards = new Map<string, Array<[number, number]>>();
  for (const entry of index.han) {
    for (const m of text.matchAll(entry.han!)) {
      const start = m.index;
      const end = start + m[0].length;
      if (entry.guard) {
        if (!guards.has(entry.guard)) guards.set(entry.guard, lexiconHanSpans(entry.guard, text));
        if (!guards.get(entry.guard)!.some(([s, e]) => s < end && start < e)) continue;
      }
      // Short Chinese names are also ordinary words; an unguarded one needs an anchor even if it was stored as text.
      const scope = entry.scope === "anchored" || (!entry.guard && [...m[0]].length < 3) ? "anchored" : "text";
      const context = entry.asset ? assetContext(text, start, end) : null;
      if (context === "company") continue;
      found.push({ entityId: entry.entityId, alias: m[0], start, end, scope: context === "mine" ? "text" : scope });
    }
  }
  for (const ticker of index.tickers) {
    for (const m of text.matchAll(ticker.pattern))
      found.push({ entityId: ticker.entityId, alias: m[0], start: m.index, end: m.index + m[0].length, scope: "ticker" });
  }

  found.sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start);
  const isAsset = (hit: Hit) => index.entities.get(hit.entityId)?.kind === "asset";
  const settle = (hits: readonly Hit[]) => {
    const kept: Hit[] = [];
    for (const hit of hits) if (!kept.some((k) => k.start < hit.end && hit.start < k.end)) kept.push(hit);
    return kept;
  };
  // A mine never takes a company's place: "Codelco Andina" names both, and a mine's name inside a company's is the company's.
  const others = settle(found.filter((hit) => !isAsset(hit)));
  const assets = settle(found.filter((hit) => isAsset(hit) && !others.some((o) => o.start <= hit.start && hit.end <= o.end)));
  return [...others, ...assets].sort((a, b) => a.start - b.start || a.end - b.end);
}

/** The roles that make 前 mean "former" in Chinese (前高管), not "before" (前三季度). */
const ZH_ROLES = "(?:高管|首席执行官|CEO|总裁|董事|员工|雇员|负责人|主席|总经理)";

/**
 * Wordings that name a company in passing (one explicit list per language): a former employee, a backer, a rival.
 * `before` must end right before the name, `after` start right after it; an entry with both needs both.
 */
const PASSING: Readonly<Record<string, ReadonlyArray<{ before?: RegExp; after?: RegExp }>>> = {
  en: [
    { before: /\b(?:former|formerly(?:\s+(?:of|with|at))?|ex)[\s-]*$/i },
    { before: /\bcompet(?:es|ed|ing|e)\s+with\s+$/i },
    { after: /^[\s-]*backed\b/i },
    { after: /^\s+veterans?\b/i },
  ],
  zh: [
    { before: /曾(?:任|在|供职于|就职于)$/ },
    // 前力拓高管, 前任力拓高管, 力拓前首席执行官, 力拓前任董事; 此前力拓宣布 and 力拓前三季度 are the company's own news.
    { before: /(?<![此之以目提当日年月面向事])前任?$/, after: new RegExp(`^${ZH_ROLES}`) },
    { after: new RegExp(`^前任?${ZH_ROLES}`) },
  ],
  es: [{ before: /\bex[\s-]*(?:(?:ejecutiv|directiv|emplead)[oa]s?|director(?:a|es)?|gerente|president[ea]|CEO)?\s*(?:de(?:\s+la)?\s+)?$/i }],
  pt: [{ before: /\bex[\s-]*(?:(?:executiv|funcionári)[oa]s?|diretor(?:a|es)?|presidente|CEO)?\s*(?:d[aeo]s?\s+)?$/i }],
};
const ALL_PASSING = Object.values(PASSING).flat();

function inPassing(text: string, span: { start: number; end: number }, language: string | null): boolean {
  const base = (language ?? "").toLowerCase().split(/[-_]/)[0]!;
  const rules = PASSING[base] ?? ALL_PASSING;
  const before = text.slice(Math.max(0, span.start - 40), span.start);
  const after = text.slice(span.end, span.end + 30);
  return rules.some((rule) => (!rule.before || rule.before.test(before)) && (!rule.after || rule.after.test(after)));
}

/** A bracket right after a name: （…） or (…), short, not nested. */
export const BRACKET = /^\s*[（(]([^（()）]{1,40})[）)]/;

/**
 * One entity's hits in one text, sorted, grouped into mentions: a name and the bracket right after it that holds
 * another spelling of the same entity (前力拓（Rio Tinto）高管, Former Barrick (巴里克) executive) are one mention,
 * so the wording around the whole decides whether it is named in passing.
 */
function mentionsOf<T extends Hit>(text: string, hits: readonly T[]): Array<{ start: number; end: number; hits: T[] }> {
  const mentions: Array<{ start: number; end: number; hits: T[] }> = [];
  for (const hit of hits) {
    const last = mentions.at(-1);
    const m = last ? BRACKET.exec(text.slice(last.end)) : null;
    const close = last && m ? last.end + m[0].length : -1;
    if (last && hit.start > last.end && hit.end < close) {
      last.hits.push(hit);
      last.end = close;
    } else if (last && hit.end <= last.end) last.hits.push(hit);
    else mentions.push({ start: hit.start, end: hit.end, hits: [hit] });
  }
  return mentions;
}

/** Where the first sentence of a body ends: a full stop before a capital (not "Nov. 18"), or a Chinese stop. */
function firstSentenceEnd(body: string): number {
  const m = /[.!?](?=\s+["“‘(]?\p{Lu})|[。！？]/u.exec(body);
  return m ? m.index + 1 : body.length;
}

function hostOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * The entities an article names. An `anchored` spelling counts only when the article also names the entity by a
 * `text` alias or a qualified ticker, is published by it, or the structure step named it in `modelSubjects`.
 * Role: `subject` when the structure step named it, or, with no model answer, when its first hit outside a passing
 * wording is in the title or the first sentence; otherwise `mention`. The model's subjects are never edited, and
 * only ids present in the index are returned.
 */
export function linkText(index: EntityIndex, input: LinkInput): EntityLink[] {
  return linkTextWithHits(index, input).links;
}

export type LinkInput = { title: string; body: string; language: string | null; url?: string; sourceOwner?: string | null; modelSubjects?: readonly string[] };

/** linkText, with every spelling found in the title and the body as well (admitted or not), for callers that need them. */
export function linkTextWithHits(index: EntityIndex, input: LinkInput): { links: EntityLink[]; hits: Array<Hit & { segment: "title" | "body" }> } {
  const publishers: EntityLink[] = [];
  const host = hostOf(input.url);
  if (host) {
    for (const { entityId, domain } of index.domains) {
      if ((host === domain || host.endsWith(`.${domain}`)) && !publishers.some((p) => p.entityId === entityId)) {
        publishers.push({ entityId, role: "publisher", method: "publisher_domain", alias: domain, segment: "source", position: null, hits: 1 });
      }
    }
  }
  if (input.sourceOwner) {
    const owner = index.resolve(input.sourceOwner) ?? index.owners.get(aliasKey(input.sourceOwner)) ?? null;
    if (owner)
      publishers.push({ entityId: owner, role: "publisher", method: "source_owner", alias: input.sourceOwner, segment: "source", position: null, hits: 1 });
  }
  const named = input.modelSubjects ? new Set(input.modelSubjects.map((id) => index.resolve(id)).filter((id): id is string => id !== null)) : null;

  const segments = [
    { segment: "title" as const, text: input.title },
    { segment: "body" as const, text: input.body },
  ];
  const hits = segments.flatMap(({ segment, text }) => findHits(index, text).map((hit) => ({ ...hit, segment, text })));
  const anchors = new Set([...publishers.map((p) => p.entityId), ...(named ?? []), ...hits.filter((h) => h.scope !== "anchored").map((h) => h.entityId)]);
  const leadEnd = firstSentenceEnd(input.body);

  const links: EntityLink[] = [];
  const byEntity = new Map<string, typeof hits>();
  for (const hit of hits) {
    if (hit.scope === "anchored" && !anchors.has(hit.entityId)) continue;
    if (!byEntity.has(hit.entityId)) byEntity.set(hit.entityId, []);
    byEntity.get(hit.entityId)!.push(hit);
  }
  for (const [entityId, own] of byEntity) {
    const plain = (["title", "body"] as const).flatMap((segment) => {
      const inSegment = own.filter((hit) => hit.segment === segment);
      return inSegment.length ? mentionsOf(inSegment[0]!.text, inSegment).filter((m) => !inPassing(inSegment[0]!.text, m, input.language)) : [];
    });
    // The structure step names companies only, so an asset's role is always read from where the text names it.
    const byModel = named && index.entities.get(entityId)?.kind !== "asset" ? named : null;
    const subject = byModel ? byModel.has(entityId) && plain.length > 0 : plain.some(({ hits: [hit] }) => hit!.segment === "title" || hit!.start < leadEnd);
    const first = own[0]!;
    links.push({
      entityId,
      role: subject ? "subject" : "mention",
      method: "text",
      alias: first.alias,
      segment: first.segment,
      position: first.start,
      hits: own.length,
    });
  }
  return { links: [...links, ...publishers], hits: hits.map(({ text: _text, ...hit }) => hit) };
}
