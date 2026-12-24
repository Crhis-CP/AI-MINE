/** How the readers of Argentine texts (ar-force.ts, ar-targets.ts, ar-lifecycle.ts) take a text apart. Pure; positions are kept. */
import { operativeAt } from "./instrument-gate.ts";
import { foldKeepingPositions, spanishNumber } from "./written-dates.ts";

/** The text's own words for a folded match: the same span of it. */
export const original = (source: string, index: number, length: number) => source.slice(index, index + length).replace(/\s+/g, " ");

/**
 * Where words stand between quotation marks: those of another act, or of this one after its next change. `open` are those
 * that nothing closes, up to the end of the line: nobody can say whose the words behind them are.
 */
function quotations(text: string): { closed: [number, number][]; open: [number, number][] } {
  const closed: [number, number][] = [],
    open: number[] = [];
  for (const { 0: sign, index } of text.matchAll(/[“”«»"]/gu)) {
    const [before, behind] = [text[index - 1] ?? " ", text[index + 1] ?? " "].map((one) => /[\s(:—–-]/u.test(one));
    // One sign may be typed for the other: what a word follows opens, what follows a word closes.
    const opens = before === behind ? "“«".includes(sign) || (sign === '"' && !open.length) : before;
    if (opens) open.push(index);
    else if (open.length) closed.push([open.pop()!, index]);
  }
  return { closed, open: open.map((from) => [from, text.indexOf("\n", from) < 0 ? text.length : text.indexOf("\n", from)]) };
}

const ORDINALS = ["primero", "segundo", "tercero", "cuarto", "quinto", "sexto", "septimo", "octavo", "noveno", "decimo"];
/** The heading of an article: “ARTÍCULO 5°.-”, “ART. 2º -”; without a mark behind the number only at the head of a line. */
const HEADING = String.raw`\bart(?:iculo|\.)\s*(?<number>\d+|unico|${ORDINALS.join("|")})\s*(?:[°º]|o\b)?\s*(?:(?<again>bis|ter|quater|quinquies)\b)?`,
  AT_THE_HEAD = String.raw`(?<=(?:^|[\n.;:”"»)]|\]|-)\s*)${HEADING}\s*(?:[.)\-–—:][.)\-–—:\s]*|(?=\s+(?!del?\b|y\b|e\b|o\b|inciso)[a-z]))`,
  DASHED = String.raw`${HEADING.replaceAll(/\?<(\w+)>/g, "?<$1Too>")}\s*[.)]?\s*[-–—][.)\-–—:\s]*`;
/** An article, a full stop or a semicolon ends a sentence; the points of “art. 5”, “S.A.”, “2.000” do not. */
const BREAKS = new RegExp(
  String.raw`${AT_THE_HEAD}|${DASHED}|(?<!\b(?:arts?|incs?|n|nros?|no|sr|sra|dr|dra|ing|lic|exp|expte|pag|ej|cfr|vgr|[a-z]\.[a-z]))[.](?=\s|$)|;`,
  "gu",
);
/** An article that changes another instrument, up to the colon behind which the new wording is printed. */
const PRINTS = /\b(?:(?:sustitu|modif|incorp|agreg|adicion|reempla|intercal)[a-z]*|redactad[oa]s?|redaccion|dira|diga)\b[^:]{0,600}:/u,
  /** The last article of an act: “Comuníquese, publíquese, dése … y archívese”. */
  CLOSES =
    /^(?:de\s+forma\b|(?:registr|comuni[cq]|publi[cq]|notifi[cq]|refrend|protocoli[cz]|insert|cumplas|archiv|dese\s+(?:cuenta|a\s+la|al\s)|hagase\s+saber|tom[ae]n?\s+(?:razon|conocimiento))[a-z]*)/u,
  /** Where an annex begins that numbers nothing: a line of its own. */
  ANNEX_LINE = /\n[ \t]*(?:sub)?anexo\b[^\n]{0,80}(?=\n|$)/u;

export type Sentence = {
  at: number;
  text: string;
  /** It is the first one of its article. */
  opens: boolean;
  /** Where its article ends. */
  until: number;
  /**
   * Whose words these are: the document's own; those of a text that it changes, printed without quotation marks; or those
   * of an annex, an agreement, an older act behind its last article.
   */
  of: "itself" | "changed" | "annexed";
};
type Article = { number: number; again: boolean; from: number; to: number; printed: number | null };

/**
 * Which articles are the document's own. They are numbered 1, 2, 3 … up to the one that closes it; only behind one that
 * prints a new wording may others stand between two of them. Where more than one reading fits, none of these is its own.
 */
function ownArticles(articles: readonly Article[], begins: (article: Article, words: RegExp) => boolean): { own: Set<number>; last: number } {
  const all = articles.map((_, at) => at),
    goesOn = (at: number) => articles[at + 1]?.number === articles[at]!.number + 1;
  const closing = (at: number) => begins(articles[at]!, CLOSES) && !goesOn(at);
  if (!articles.some(({ printed }) => printed !== null)) {
    // Nothing is printed here: a number misprinted does not matter. Behind the last article they begin again.
    const restarts = all.find((at) => at > 0 && !articles[at]!.again && articles[at]!.number === 1),
      last = all.find(closing) ?? (restarts ?? articles.length) - 1;
    return { own: new Set(all.slice(0, last + 1)), last };
  }
  const reached: boolean[] = [articles[0]!.number === 1],
    printing = new Set<number>();
  for (const at of all) {
    const { number, again, printed } = articles[at]!;
    if (at > 0) reached[at] = !again && ((reached[at - 1]! && goesOn(at - 1)) || printing.has(number - 1));
    if (reached[at] && printed !== null) printing.add(number);
  }
  const last = all.find((at) => reached[at] && closing(at)) ?? reached.lastIndexOf(true),
    leads: boolean[] = [],
    later = new Set<number>();
  for (let at = last; at >= 0; at--) {
    const { number, printed } = articles[at]!;
    leads[at] = at === last || (leads[at + 1]! && goesOn(at)) || (printed !== null && later.has(number + 1));
    if (leads[at]) later.add(number);
  }
  const fitting = all.filter((at) => reached[at] && leads[at]),
    alone = fitting.filter((at) => fitting.every((other) => other === at || articles[other]!.number !== articles[at]!.number));
  if (fitting[0] === 0) return { own: new Set(alone), last };
  const first = articles.findIndex(({ printed }) => printed !== null);
  return { own: new Set(all.slice(0, first + 1)), last: Math.max(first, last) };
}

/** The sentences behind a position, each with whose it is; `bare` is the folded text without its quotations. */
function sentencesOf(text: string, bare: string, from: number): Sentence[] {
  const breaks = [...bare.slice(from).matchAll(BREAKS)].map((m) => {
    const heading = m.groups?.number ?? m.groups?.numberToo;
    return {
      from: from + m.index,
      to: from + m.index + m[0].length,
      number: heading && (heading === "unico" ? 1 : Number(heading) || ORDINALS.indexOf(heading) + 1),
      again: !!(m.groups?.again ?? m.groups?.againToo),
    };
  });
  const headings = breaks.flatMap(({ number, ...one }) => (number ? [{ ...one, number }] : []));
  const articles = headings.map(({ number, again, to }, at): Article => {
    const end = headings[at + 1]?.from ?? text.length,
      words = bare.slice(to, end),
      colon = words.match(PRINTS),
      behind = colon ? to + colon.index! + colon[0].length : /:\s*$/u.test(words) ? end : null;
    const quoted = behind !== null && /^\s*[“”"«'‘]/u.test(text.slice(behind, behind + 40));
    return { number, again, from: to, to: end, printed: quoted ? null : behind };
  });
  const { own, last } = articles.length
    ? ownArticles(articles, ({ from: at }, words) => words.test(bare.slice(at, at + 60)))
    : { own: new Set<number>(), last: -1 };
  // Behind the formula that closes it, or behind the heading of an annex, nothing is the document's own.
  const closing = articles[last],
    since = closing?.from ?? from,
    formula = closing && CLOSES.test(bare.slice(since, since + 60)) ? Math.max(since, bare.slice(since, since + 700).search(/\barchiv/u) + since) : null,
    annex = bare.slice(since).match(ANNEX_LINE),
    ends = [formula === null ? -1 : bare.indexOf("\n", formula), annex ? since + annex.index! : -1].filter((at) => at >= 0),
    end = Math.min(text.length, ...ends);
  const whose = (at: number): Sentence["of"] | null => {
    if (at >= end) return "annexed";
    const index = articles.findLastIndex((one) => one.from <= at),
      article = articles[index];
    if (!article) return articles.length ? null : "itself";
    if (index > last) return "annexed";
    return own.has(index) && (article.printed === null || at < article.printed) ? "itself" : "changed";
  };
  const out: Sentence[] = [];
  let at = from,
    opens = false;
  const add = (to: number) => {
    const words = bare.slice(at, to),
      lead = words.search(/[a-z0-9]/u),
      of = lead < 0 ? null : whose(at + lead);
    if (lead < 0) return false;
    if (of)
      out.push({
        at: at + lead,
        text: words.slice(lead).replace(/[\s.–—-]+$/u, ""),
        opens,
        of,
        until: articles.find((one) => one.to > at + lead)?.to ?? text.length,
      });
    return true;
  };
  // A new wording ends the sentence that announces it, as a full stop does.
  const cuts = [...breaks, ...[end, ...articles.flatMap(({ printed }) => printed ?? [])].map((cut) => ({ from: cut, to: cut, number: undefined }))].sort(
    (a, b) => a.from - b.from,
  );
  for (const { from: start, to, number } of cuts) {
    if (start < at) continue;
    const said = add(start);
    at = to;
    opens = !!number || (opens && !said);
  }
  add(text.length);
  return out;
}

export type Reading = {
  /** Lower case, without accents, every character where it was; line breaks stay. */
  folded: string;
  /** The same without what stands in quotation marks. */
  bare: string;
  quotations: ReturnType<typeof quotations>;
  /** Where the text begins to lay something down, behind its recitals. */
  from: number;
  sentences: Sentence[];
};
export function readingOf(text: string): Reading {
  const plain = foldKeepingPositions(text),
    folded = plain.replace(/ /gu, (blank, at) => (text[at] === "\n" ? "\n" : blank)),
    marks = quotations(text),
    from = Math.max(0, operativeAt(plain));
  let bare = "",
    at = 0;
  // Those inside others go with them.
  for (const [open, close] of [...marks.closed].sort(([a], [b]) => a - b)) {
    if (open < at) continue;
    bare += folded.slice(at, open) + " ".repeat(close + 1 - open);
    at = close + 1;
  }
  bare += folded.slice(at);
  return { folded, bare, quotations: marks, from, sentences: sentencesOf(text, bare, from) };
}
export const within = (ranges: readonly (readonly [number, number])[], at: number) => ranges.some(([from, to]) => from < at && at < to);

/** What a document calls itself: “la presente medida”, “esta resolución general”, “el presente Decreto N° 900/2026”. */
export const ACT = String.raw`(?:medidas?|resolucion(?:es)?|decretos?|ley(?:es)?|normas?|normativas?|disposicion(?:es)?|decision(?:es)?|actos?|ordenanzas?|reglamentos?|reglamentacion(?:es)?|regimen|procedimientos?|programas?)\b(?:\s+(?:general(?:es)?|acuerdos?|conjuntas?|administrativ[ao]s?|legal(?:es)?|reglamentari[ao]s?|normativ[ao]s?)\b)*(?:\s+(?:n(?:ro)?\s*[.°ºo]*\s*)?\d[\d.]*(?:\/\d{2,4})?)?`;
export const ITSELF = String.raw`(?:(?:el|la|los|las)\s+)?(?:presentes?\b(?:\s+${ACT})?|est[aeo]s?\s+${ACT})`;
/** What stands before it where all of it is meant: “las disposiciones del”, “lo dispuesto en la”, “las modificaciones introducidas por el”. */
export const ALL_OF = String.raw`(?:lo\s+(?:dispuesto|establecido|previsto|normado|resuelto|aprobado|ordenado)|l[ao]s?\s+(?:disposicion(?:es)?|normas?|modificacion(?:es)?|medidas?|prevision(?:es)?|reformas?|prescripcion(?:es)?|reglas?|cambios)(?:\s+(?:contenid|establecid|introducid|dispuest|aprobad|previst|efectuad|realizad)[oa]s?)?)\s+(?:del\s+|(?:en|por|de|mediante|a\s+traves\s+de)\s+)`;

/** A span as these texts count it, in words and in figures, whichever comes first: “TREINTA (30) días”, “30 (treinta) días”. */
const SPELLED = String.raw`[a-z]+(?:\s+[a-z]+){0,4}`;
export const COUNT = String.raw`(?:(?<figures>\d{1,3})\s*(?:\(\s*(?<inWords>${SPELLED})\s*\))?|(?<spelled>${SPELLED})\s*(?:\(\s*(?<inFigures>\d{1,3})\s*\))?)`;
export type Counted = Partial<Record<"figures" | "inWords" | "spelled" | "inFigures", string>>;
/** Null for “DIEZ (30) días” as well: one of the two is misread or misprinted. */
export function countOf({ figures, inWords, spelled, inFigures }: Counted): number | null {
  // Of “en el plazo de diez” the last word is the number.
  const words = (inWords ?? spelled ?? "").split(/\s+/u);
  const said = words.reduce<number | null>((found, _, at) => found ?? spanishNumber(words.slice(at).join(" ")), null),
    written = figures ?? inFigures;
  if (written === undefined) return said || null;
  return said !== null && said !== Number(written) ? null : Number(written) || null;
}
