// Story keys (TASK-1041): which stories of the last days may be one story that grouping founded more than once.
// Grouping decides a report when it arrives, against a handful of candidates: two copies of one wire report decided at
// the same moment each found an event, and a development that recall never set beside the story's first report founds
// a story of its own, which the next development may then join instead. Nothing looks at the stories again. The key
// is that second look, without a model: from what the cards of two stories say, is there a reason to ask whether they
// are one story?
//   twin      two sources carry the same original headline within TWIN_WINDOW_HOURS
//   name      both reader titles carry the same proper name, in Latin letters, that is no company or organisation
//             the library knows: a mine, a project, a plant, a law (Los Bronces, Vicuña, Reinfo)
//   asset     both reader titles name the same mine, project or plant of the register, in whatever spelling it knows
//             (西芒杜 and Simandou), or two parts of one (Josemaría and Filo del Sol): pipeline/entities/assets.ts.
//             A mine both titles write in Latin letters is tied twice, as a name and as an asset
//   document  both name the same 《…》 document (events/relate.ts documentKeys)
//   amount    both titles name the same company and the cards state the same sum of money
//   wording   the reader copy of the two cards overlaps (events/relate.ts lexicalSimilarity, the live recall's measure)
// A tie is a question, not an answer: every key is also shared by cards of different events (two discoveries of one
// company, two forecasts about one project), so the pair goes to the judge that decides every other merge. Only a
// twin is marked certain, and whether to act on that without the judge is the caller's decision.
// Pure: the caller reads the cards and applies what it decides. scripts/story-key-replay.ts replays it over a truth
// set of the private evaluation repository so scripts/exam.ts can hold it against the judges' labels.
import { documentKeys, gramOverlap, keyQuantities, lexicalGrams, reportText } from "../../events/relate.ts";
import { assetRoot, assetsNamed } from "../entities/assets.ts";
import { type EntityIndex, findHits } from "../entities/link.ts";
import { aliasKey, hasHan } from "../entities/normalize.ts";

/**
 * Names the rules and every bar below; a stored or reported result carries it. v1 was the key before the library held
 * mines (measured offline only, never run in production); v2 asks every question of v1 and adds the asset tie. The
 * register has a version of its own (EntityIndex.assetVersion), kept on each asset tie and no part of this one: what
 * the judge answers about two stories holds whatever tied them, so a pair is not asked again when the register grows.
 */
export const STORY_KEY_VERSION = "story-key-v2";

/** Two cards further apart than this are not compared: the recall window of the live engine (events/group.ts RECALL_DAYS). */
export const KEY_WINDOW_DAYS = 14;
/** Copies of one wire report appear within hours; the window of the live re-merge (events/group.ts REMERGE_WINDOW_HOURS). */
export const TWIN_WINDOW_HOURS = 72;
/** A shorter original headline is too generic to tie two sources ("Copper price update"): letters and digits, spaces not counted. */
export const TWIN_MIN_LATIN = 24;
export const TWIN_MIN_HAN = 12;
/** Reader copy (title and the start of the summary) this alike is worth a question. Start value, measured on the two first truth sets. */
export const WORDING_MIN = 0.3;
/** Reader titles alone this alike are worth a question. Start value, measured on the two first truth sets. */
export const TITLE_WORDING_MIN = 0.5;

export type KeyKind = "twin" | "name" | "asset" | "document" | "amount" | "wording";

/** One public card as the key reads it: a fact's lead report. */
export interface KeyCard {
  id: string;
  /** The story the card is in now. A card in no story stands under an id of its own. */
  story: string;
  /** The reader title and summary. */
  title: string;
  summary: string;
  /** The headline as the source wrote it; null when it is not known. */
  originalTitle: string | null;
  /** Who published it; twins are copies carried by different sources. Null when not known: such a card is no twin. */
  source: string | null;
  /** When readers first saw it, in milliseconds. */
  at: number;
}

/** What one card offers to tie its story to another. */
export interface CardKeys {
  twin: string | null;
  names: ReadonlySet<string>;
  /** Mines, projects and plants of the register the title names, each as the largest asset it is a part of. */
  assets: ReadonlySet<string>;
  documents: ReadonlySet<string>;
  /** Companies and organisations of the library the title names. */
  parties: ReadonlySet<string>;
  /** Sums of money the title states (events/relate.ts keyQuantities, currency amounts only): a summary also quotes prices. */
  sums: ReadonlySet<string>;
}

/** One reason two stories may be one: the key, and the card of each that carries it. */
export interface StoryTie {
  kind: KeyKind;
  key: string;
  a: string;
  b: string;
  /** On an asset tie: the register it was read with (EntityIndex.assetVersion). Equal versions name equal assets. */
  version?: string;
}

/**
 * Two stories with at least one tie. `a` is the story whose earliest card among the cards given came first: the same
 * two stories can come the other way round from another window of cards, so a caller that keeps pairs orders them itself.
 */
export interface StoryPair {
  a: string;
  b: string;
  ties: StoryTie[];
  /** A twin ties them: the same report carried twice. */
  certain: boolean;
}

const HOUR = 3_600_000;

/** An original headline folded for comparison: accents, case, punctuation and spacing do not tell two copies apart. */
export function twinKey(originalTitle: string | null | undefined): string | null {
  const key = (originalTitle ?? "")
    .normalize("NFKC")
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  const size = [...key.replace(/ /g, "")].length;
  return size >= (hasHan(key) ? TWIN_MIN_HAN : TWIN_MIN_LATIN) ? key : null;
}

// A run of Latin-script words in Chinese copy: every word starts with a letter, so an amount or a year ends the run.
const LATIN = "(?!\\p{Script=Han})[\\p{L}\\p{M}]";
const LATIN_NAME = new RegExp(`${LATIN}(?:(?!\\p{Script=Han})[\\p{L}\\p{M}\\p{N}'’.&-])*(?: ${LATIN}(?:(?!\\p{Script=Han})[\\p{L}\\p{M}\\p{N}'’.&-])*)*`, "gu");
/** Capitalised words that name nothing in particular: measures, reporting terms and titles a headline keeps in Latin letters. */
const NOT_A_NAME = new Set([
  ...["ebitda", "capex", "opex", "jorc", "covid", "gdp", "etf", "ipo", "esg", "ceo", "cfo", "coo", "usd", "lce", "fob", "cif"],
  ...["moz", "koz", "mtpa", "ktpa", "tpa", "tpd", "gwh", "mwh", "twh", "kwh", "ppm", "bbl"],
]);

/**
 * The companies and organisations the library finds in `text`. The mines it also holds are left out: a company in
 * two titles is no reason to ask (it does many things in a fortnight), a mine in two titles is one (assetsNamed).
 */
const companyHits = (index: EntityIndex, text: string) => findHits(index, text).filter((hit) => index.entities.get(hit.entityId)?.kind !== "asset");

/**
 * The proper names a reader title keeps in Latin letters, folded (aliasKey), without the ones the library knows as a
 * company or an organisation. A name starts with a capital letter and has three letters or more; a word written all
 * in capitals counts from four (REINFO, RIGI; not US, EU, kt) and is a name of its own inside a longer run too
 * ("Ley MAPE" and "MAPE"). Otherwise the whole run is one name: "Northern Star" and "Northern Minerals" share nothing.
 * A mine of the register stays a name as well: where the register is not sure a spelling means the mine (Candelaria
 * without a mine word beside it), two titles that both write it are still tied.
 */
export function headlineNames(title: string, index: EntityIndex): Set<string> {
  const known = companyHits(index, title);
  const out = new Set<string>();
  const lettersOf = (text: string) => [...text].filter((char) => /\p{L}/u.test(char));
  const acronym = (word: string) => {
    const letters = lettersOf(word);
    return letters.length >= 4 && letters.every((char) => char === char.toUpperCase() && char !== char.toLowerCase());
  };
  for (const match of title.matchAll(LATIN_NAME)) {
    const raw = match[0].replace(/[.&'’-]+$/u, "");
    const start = match.index;
    const end = start + raw.length;
    if (known.some((hit) => hit.start < end && start < hit.end)) continue;
    const words = raw.split(" ");
    for (const word of words) if (acronym(word) && !NOT_A_NAME.has(aliasKey(word))) out.add(aliasKey(word));
    const key = aliasKey(raw);
    if (NOT_A_NAME.has(key)) continue;
    const letters = lettersOf(raw);
    const first = letters[0] ?? "";
    if (first !== first.toUpperCase() || first === first.toLowerCase()) continue;
    const capitals = words.length === 1 && letters.every((char) => char === char.toUpperCase());
    if (letters.length < (capitals ? 4 : 3)) continue;
    out.add(key);
  }
  return out;
}

/** The keys of one card. */
export function cardKeys(card: Pick<KeyCard, "title" | "summary" | "originalTitle">, index: EntityIndex): CardKeys {
  return {
    twin: twinKey(card.originalTitle),
    names: headlineNames(card.title, index),
    // The title only: a summary also names mines in passing (a peer, a neighbour, the last record).
    assets: new Set(
      assetsNamed(index, card.title)
        .map((id) => assetRoot(index, id))
        .filter((id): id is string => id !== null),
    ),
    documents: new Set(documentKeys([card.title, card.summary])),
    parties: new Set(
      companyHits(index, card.title)
        .filter((hit) => hit.scope !== "anchored")
        .map((hit) => hit.entityId),
    ),
    sums: new Set([...keyQuantities(card.title)].filter((quantity) => !/^(?:pct|t|oz|n):/.test(quantity))),
  };
}

/**
 * The copy the wording is compared on: title and the start of the summary (events/relate.ts reportText) without the
 * companies the library knows. Written out in Chinese and in Latin letters, one company name is a third of a short
 * title, and two cards about different doings of one company would overlap on the name alone.
 */
export function eventWording(card: Pick<KeyCard, "title" | "summary">, index: EntityIndex): { title: string; text: string } {
  const without = (text: string) => {
    let out = "";
    let from = 0;
    for (const hit of companyHits(index, text).sort((x, y) => x.start - y.start)) {
      if (hit.start < from) continue;
      out += text.slice(from, hit.start);
      from = hit.end;
    }
    return (out + text.slice(from)).replace(/[（(]\s*[）)]/gu, "");
  };
  const title = without(card.title);
  return { title, text: reportText(title, without(card.summary)) };
}

const shared = (left: ReadonlySet<string>, right: ReadonlySet<string>): string[] => [...left].filter((value) => right.has(value)).sort();

/**
 * Every pair of stories with a reason to ask whether they are one, the pair with the most kinds of reason first.
 * Cards are compared across stories only, and only when readers first saw them within the window of the key.
 */
export function storyPairs(cards: readonly KeyCard[], index: EntityIndex): StoryPair[] {
  const ordered = [...cards].sort((x, y) => x.at - y.at || (x.id < y.id ? -1 : 1));
  const keys = ordered.map((card) => cardKeys(card, index));
  // Every card is compared with every other of the window: the bigrams of each are built once.
  const wordings = ordered.map((card) => {
    const wording = eventWording(card, index);
    return { text: lexicalGrams(wording.text), title: lexicalGrams(wording.title) };
  });
  const founded = new Map<string, number>();
  for (const card of ordered) if (!founded.has(card.story)) founded.set(card.story, founded.size);
  const pairs = new Map<string, StoryPair>();
  const seen = new Set<string>();
  for (let i = 0; i < ordered.length; i++) {
    const x = ordered[i]!;
    for (let j = i + 1; j < ordered.length; j++) {
      const y = ordered[j]!;
      if (y.at - x.at > KEY_WINDOW_DAYS * 24 * HOUR) break;
      if (x.story === y.story) continue;
      const kx = keys[i]!;
      const ky = keys[j]!;
      const ties: Array<[KeyKind, string]> = [];
      // Two sources, both known: a card whose source is not known may be the same source repeating its headline.
      const twoSources = x.source !== null && y.source !== null && x.source !== y.source;
      if (kx.twin && kx.twin === ky.twin && twoSources && y.at - x.at <= TWIN_WINDOW_HOURS * HOUR) ties.push(["twin", kx.twin]);
      for (const name of shared(kx.names, ky.names)) ties.push(["name", name]);
      for (const asset of shared(kx.assets, ky.assets)) ties.push(["asset", asset]);
      for (const document of shared(kx.documents, ky.documents)) ties.push(["document", document]);
      const parties = shared(kx.parties, ky.parties);
      if (parties.length) for (const sum of shared(kx.sums, ky.sums)) ties.push(["amount", `${parties[0]} ${sum}`]);
      if (gramOverlap(wordings[i]!.text, wordings[j]!.text) >= WORDING_MIN || gramOverlap(wordings[i]!.title, wordings[j]!.title) >= TITLE_WORDING_MIN)
        ties.push(["wording", ""]);
      if (!ties.length) continue;
      const [a, b] = founded.get(x.story)! <= founded.get(y.story)! ? [x, y] : [y, x];
      const id = `${a.story}\u0000${b.story}`;
      const pair = pairs.get(id) ?? { a: a.story, b: b.story, ties: [], certain: false };
      pairs.set(id, pair);
      for (const [kind, key] of ties) {
        // One tie per key and pair of stories: the first two cards that show it.
        if (seen.has(`${id}\u0000${kind}\u0000${key}`)) continue;
        seen.add(`${id}\u0000${kind}\u0000${key}`);
        pair.ties.push({ kind, key, a: a.id, b: b.id, ...(kind === "asset" ? { version: index.assetVersion } : {}) });
        if (kind === "twin") pair.certain = true;
      }
    }
  }
  const kinds = (pair: StoryPair) => new Set(pair.ties.map((tie) => tie.kind)).size;
  return [...pairs.values()].sort(
    (x, y) => Number(y.certain) - Number(x.certain) || kinds(y) - kinds(x) || founded.get(x.a)! - founded.get(y.a)! || founded.get(x.b)! - founded.get(y.b)!,
  );
}

/**
 * The story each story ends in when the given pairs are taken as one story each: the story founded first in every
 * connected group survives. Stories no pair names are not listed.
 */
export function converge(pairs: readonly Pick<StoryPair, "a" | "b">[], cards: readonly Pick<KeyCard, "story" | "at" | "id">[]): Map<string, string> {
  const founded = new Map<string, number>();
  for (const card of [...cards].sort((x, y) => x.at - y.at || (x.id < y.id ? -1 : 1))) if (!founded.has(card.story)) founded.set(card.story, founded.size);
  const parent = new Map<string, string>();
  const find = (story: string): string => {
    let root = story;
    while (parent.get(root) !== undefined && parent.get(root) !== root) root = parent.get(root)!;
    parent.set(story, root);
    return root;
  };
  const rank = (story: string) => founded.get(story) ?? Number.MAX_SAFE_INTEGER;
  for (const pair of pairs) {
    const a = find(pair.a);
    const b = find(pair.b);
    if (a === b) continue;
    const [keep, leave] = rank(a) < rank(b) || (rank(a) === rank(b) && a < b) ? [a, b] : [b, a];
    parent.set(leave, keep);
    parent.set(keep, keep);
  }
  return new Map([...parent.keys()].map((story) => [story, find(story)]));
}
