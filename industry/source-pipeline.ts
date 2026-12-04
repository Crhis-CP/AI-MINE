// Rules of the automatic source pipeline (TASK-0770, docs/04-architecture/source-pipeline.md): how a candidate
// is probed, what a trial must show before it becomes an editorial source, and the daily caps on promotion.
// Pure data and pure functions: the worker reads them, tests check them, nothing here fetches.

export type CandidatePublisher = "government" | "company" | "association" | "media" | "data";

/** Catalogue defaults by kind of publisher; a catalogue entry may override tier and first_party. */
export const PUBLISHER_DEFAULTS: Readonly<Record<CandidatePublisher, { tier: "T1" | "T1_5" | "T2"; first_party: boolean; rank: number }>> = Object.freeze({
  government: { tier: "T1", first_party: true, rank: 0 },
  company: { tier: "T1_5", first_party: true, rank: 1 },
  association: { tier: "T1_5", first_party: true, rank: 2 },
  data: { tier: "T1", first_party: true, rank: 3 },
  media: { tier: "T2", first_party: false, rank: 4 },
});

export const SOURCE_PIPELINE = Object.freeze({
  /** Candidates probed per worker tick (every 10 minutes): about 860 a day at most, well under the host pacing. */
  probesPerTick: 6,
  /** Configurations tried per candidate before it is parked as no_config. */
  configsPerProbe: 4,
  probe: Object.freeze({
    minItems: 3,
    /** Share of items with a title of at least 8 characters and an http(s) link. */
    minValidShare: 0.9,
    /** Share of items whose link stays on the entry's site (menus and link farms point elsewhere). */
    minSameSiteShare: 0.8,
    /** Share of items with a publication date the collector could read. */
    minDatedShare: 0.5,
    /** The newest dated item must be at most this old. */
    maxNewestAgeDays: 60,
    /** Below this share of mining items the trial runs with the mining filter (ingestNoiseFilter.requireAnyLexicon). */
    filterBelowRelevance: 0.3,
  }),
  trial: Object.freeze({
    /** A trial is judged after this many days of collection, and given up after maxDays without enough items. */
    minDays: 7,
    maxDays: 21,
    minRuns: 5,
    minSuccessShare: 0.8,
    /** New (non-backfill) items collected during the trial; with the mining filter on, every one is relevant. */
    minNewItems: 2,
    minDatedShare: 0.5,
  }),
  promotion: Object.freeze({
    /** New editorial sources a day (Beijing day). */
    maxPerDay: 10,
    /** Expected new items a day from all promoted pipeline sources together (each one costs model calls). */
    maxItemsPerDay: 300,
  }),
  repair: Object.freeze({
    /** A pipeline source failing this long is re-probed for a working configuration... */
    failingDays: 2,
    /** ...and paused (enabled=false, candidate parked as broken) when nothing works after this long. */
    pauseAfterDays: 7,
  }),
  /** Back-off before probing a parked candidate again, by reason; null: only when the catalogue entry changes. */
  retryDays: Object.freeze({
    unreachable: [1, 3, 7, 30],
    deferred: [0],
    challenge: [30],
    robots_disallowed: [30],
    stale: [14, 30],
    too_few_items: [14, 30],
    off_topic: [30, 60],
    no_config: null,
    duplicate: null,
    broken: [7, 30],
    blocked_intake: [3, 30],
  }) as Readonly<Record<string, readonly number[] | null>>,
});

/** Days to wait before the next probe after `attempts` failed ones for `reason`; null means wait for a catalogue change. */
export function retryAfterDays(reason: string, attempts: number): number | null {
  const steps = reason in SOURCE_PIPELINE.retryDays ? SOURCE_PIPELINE.retryDays[reason]! : [7, 30];
  if (steps === null) return null;
  return steps[Math.min(Math.max(attempts - 1, 0), steps.length - 1)]!;
}

/**
 * Mining words in the languages the catalogue covers. Matched on lower-cased text with accents removed, as whole
 * words or word starts, so "mina" does not hit "determina". Used to measure a candidate's relevance and, through
 * ingestNoiseFilter.requireAnyLexicon = "mining", to keep only mining items of a general source (a ministry's
 * whole news list) before anything is stored or judged.
 */
const MINING_PATTERNS: readonly string[] = [
  // es / pt
  "miner[ioa]s?",
  "mineria",
  "mineracao",
  "mineral(es)?",
  "minas?",
  "yacimientos?",
  "jazidas?",
  "litio",
  "cobre",
  "oro",
  "plata",
  "uranio",
  "potasio",
  "salar(es)?",
  "salmuera",
  "exploracion",
  "prospecci",
  "cateo",
  "metalifer",
  "geolog",
  "segemar",
  "rigi",
  "canteras?",
  "regalias",
  // en
  "mining",
  "miners?",
  "mines?",
  "lithium",
  "copper",
  "gold",
  "silver",
  "nickel",
  "cobalt",
  "zinc",
  "uranium",
  "potash",
  "rare earths?",
  "ore",
  "smelter",
  "drilling",
  "exploration",
  "royalt",
  // fr
  "miniere",
  "minier",
  "gisement",
];
const MINING_REGEX = new RegExp(`(?<![\\p{L}\\p{N}])(?:${MINING_PATTERNS.join("|")})`, "u");
const CHINESE_MINING = /矿|锂|铜|金矿|稀土|冶炼|勘探|采矿/u;

export const LEXICONS = Object.freeze({ mining: true });
export type LexiconName = keyof typeof LEXICONS;

export function foldText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase();
}

/** True when the text names mining in one of the catalogue languages. */
export function matchesLexicon(name: LexiconName, text: string): boolean {
  if (name !== "mining") return false;
  return MINING_REGEX.test(foldText(text)) || CHINESE_MINING.test(text);
}

/**
 * Known list layouts of publishing platforms: a candidate whose entry URL matches gets this configuration to try,
 * before guessing. One template covers every news list of the platform (argentina.gob.ar has dozens).
 */
export const PLATFORM_TEMPLATES: readonly { name: string; match: RegExp; config: (url: string) => Record<string, unknown> }[] = Object.freeze([
  {
    name: "argentina.gob.ar news list",
    match: /^https:\/\/www\.argentina\.gob\.ar\/[a-z0-9/_-]*noticias\/?$/,
    config: (url: string) => ({
      url,
      language: "es",
      itemSelector: 'a.panel.panel-default[href^="/noticias/"]',
      linkSelector: "a[href]",
      titleSelector: "h3",
      publishedAtSelector: "time",
      sourceDate: { format: "iso8601", language: "es" },
      allowUrlPrefixes: ["https://www.argentina.gob.ar/noticias/"],
    }),
  },
]);
