// The numbers-and-dates set (TASK-1091), the part without a database: which pieces of an original a judge is shown
// beside the Chinese copy, the order the copies are numbered in, what the program's own findings say to each
// question, and the files of a set. The draw is scripts/figure-set.ts; scripts/exam.ts reads the judged set as any
// other set of questions with standard answers (kind "facts"). Pure.
import { createHash } from "node:crypto";
import { MONTH_PATTERN, RELATIVE_DAY, RELATIVE_YEAR } from "../packages/backend/src/pipeline/understand/calendar.ts";
import type { FigureFinding } from "../packages/backend/src/pipeline/understand/figures.ts";

/**
 * The two questions a judge answers of one copy (docs/05-quality/selection-handbook.md section 8). scale: does a
 * reader of the copy take some amount ten times or more off what the original says. any: is any number or date of the
 * copy not what the original says, an amount off by a scale included. The first is the critical one: the line is none
 * at all. The second counts the first in, so two judges who see the same wrong figure and name the fault differently
 * still agree the copy is wrong, and a flag of the program is held against one question whatever it calls the fault.
 */
export const QUESTIONS = ["scale", "any"] as const;
export type Question = (typeof QUESTIONS)[number];
export const OPTIONS = { no: "没有", yes: "有" } as const;

/**
 * Languages whose number words are read below; of any other, only digits, Chinese numerals, month names and the
 * shared relative days are. A figure in words stands alone as often as beside a digit ("twenty tonnes", "quinientos
 * empleos", "une centaine de salariés"), so what is read is whatever a copy could turn into a number or a date: the
 * cardinals from two up with their teens, tens and hundreds, the scale words, fractions and ordinals from the second
 * on, multiples, the nouns that count (dozen, decena, dizaine), spans of years, and the month, week or part of a year
 * meant relative to the article's own. Not read, because they are in every sentence: "one", the articles that stand
 * for it, "first" and "both". Nor can a list say what a copy counted for itself. The handbook (section 8) therefore
 * has a judge check the original before holding such a figure absent from it.
 */
const WORDS: Record<string, string> = {
  en: [
    "hundreds?|thousands?|millions?|billions?|trillions?|half|halv(?:e|es|ed|ing)|thirds?|quarters?|dozens?|couple|pairs?|twice|thrice",
    "doubl(?:e|es|ed|ing)|tripl(?:e|es|ed|ing)|trebl(?:e|es|ed|ing)|quadrupl(?:e|es|ed|ing)",
    "(?:two|three|four|five|six|seven|eight|nine|ten|hundred|thousand)fold|decades?|century|centuries|fortnights?|zero",
    "two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen",
    "twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety",
    "second|fourths?|fifths?|sixths?|sevenths?|eighths?|ninths?|tenths?|eleventh|twelfth|twentieth|hundredths?|thousandths?",
    "tomorrow|(?:next|last|this|coming|previous|past) (?:month|week)|year[- ]end|mid[- ]?year|per ?cent(?:age)?",
    "(?:end|start|beginning|middle) of (?:the|this|next|last) (?:year|month)",
  ].join("|"),
  es: [
    "cien|cientos?|mil|miles|mill[oó]n|millones|bill[oó]n|billones|millardos?|mitad|tercios?|dobles?|triples?|y medi[oa]|par(?= de)",
    "trimestres?|semestres?|bimestres?|cuatrimestres?|duplic\\p{L}*|triplic\\p{L}*|cuadruplic\\p{L}*",
    "d[eé]cadas?|decenios?|siglos?|lustros?|quinquenios?|bienios?|trienios?|cero",
    "decenas?|docenas?|quincenas?|veintenas?|treintenas?|centenar(?:es)?|centenas?|millar(?:es)?",
    "dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|diecis[eé]is|diecisiete|dieciocho|diecinueve",
    "veinte|veinti(?:[uú]n|uno|una|d[oó]s|tr[eé]s|cuatro|cinco|s[eé]is|siete|ocho|nueve)|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa",
    "(?:dos|tres|cuatro|seis|ocho)cient[oa]s|quinient[oa]s|setecient[oa]s|novecient[oa]s",
    "segund[oa]s?|tercer[oa]?s?|cuart[oa]s?|quint[oa]s?|sext[oa]s?|s[eé]ptim[oa]s?|octav[oa]s?|noven[oa]s?|d[eé]cim[oa]s?",
    "mañana|(?:pr[oó]xim[oa]|pasad[oa]|est[ea]) (?:mes|semana)|(?:mes|semana) (?:pr[oó]xim[oa]|pasad[oa]|que viene)",
    "(?:fin|fines|final|finales|mediados|principios|inicios?|comienzos?|cierre) del? (?:año|mes)",
  ].join("|"),
  pt: [
    "cem|centos?|mil|milhar(?:es)?|milh[aã]o|milh[oõ]es|bilh[aã]o|bilh[oõ]es|metade|ter[cç]os?|triplo|e mei[oa]|par(?= de)",
    "dobr(?:o|a|ou|aram|ar|ad[oa]s?)|trimestres?|semestres?|bimestres?|quadrimestres?|duplic\\p{L}*|triplic\\p{L}*|quadruplic\\p{L}*",
    "d[eé]cadas?|s[eé]culos?|quinqu[eê]nios?|bi[eê]nios?|tri[eê]nios?|zero|dezenas?|d[uú]zias?|quinzenas?|centenas?",
    "dois|duas|tr[eê]s|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|treze|catorze|quatorze|quinze|dezesseis|dezasseis|dezessete|dezassete",
    "dezoito|dezenove|dezanove|vinte|trinta|quarenta|cinquenta|cinqüenta|sessenta|setenta|oitenta|noventa",
    "duzent[oa]s|trezent[oa]s|quatrocent[oa]s|quinhent[oa]s|seiscent[oa]s|setecent[oa]s|oitocent[oa]s|novecent[oa]s",
    // "segundo" is also "according to", in every other sentence: read only where what follows makes it the ordinal.
    "segundas?|segundo(?=\\s+(?:maior|menor|lugar|colocad[oa]|ano|m[eê]s|dia)(?!\\p{L}))|terceir[oa]s?|quart[oa]s?|quint[oa]s?|sext[oa]s?",
    "s[eé]tim[oa]s?|oitav[oa]s?|non[oa]s?|d[eé]cim[oa]s?",
    "amanh[aã]|(?:pr[oó]xim[oa]|passad[oa]|est[ea]|nest[ea]|dest[ea]) (?:m[eê]s|semana)|(?:m[eê]s|semana) (?:passad[oa]|que vem)",
    "(?:fim|final|meados|in[ií]cio|come[cç]o) d[eo] (?:ano|m[eê]s)",
  ].join("|"),
  fr: [
    "cents?|mille|milliers?|millions?|milliards?|moiti[eé]|demie?|tiers|quarts?|doubl\\p{L}*|tripl\\p{L}*|quadrupl\\p{L}*",
    "trimestres?|semestres?|d[eé]cennies?|si[eè]cles?|z[eé]ro|mai",
    "dizaines?|douzaines?|quinzaines?|vingtaines?|trentaines?|quarantaines?|cinquantaines?|soixantaines?|centaines?",
    "deux|trois|quatre|cinq|six|sept|huit|neuf|dix|onze|douze|treize|quatorze|quinze|seize|vingts?|trente|quarante|cinquante|soixante",
    "septante|huitante|octante|nonante",
    "deuxi[eè]mes?|seconde?s?|troisi[eè]mes?|quatri[eè]mes?|cinqui[eè]mes?|sixi[eè]mes?|septi[eè]mes?|huiti[eè]mes?|neuvi[eè]mes?|dixi[eè]mes?",
    "demain|(?:mois|semaine) (?:prochaine?|derni(?:er|[eè]re)|pass[eé]e?)|ce mois(?:-ci)?",
    "(?:fin|milieu|d[eé]but) (?:de l['’]|d['’])ann[eé]e|(?:fin|d[eé]but|milieu) du mois|mi-ann[eé]e",
  ].join("|"),
  zh: "",
};
/** Month names long enough to be nothing else; the short forms (mar, set, out, dic) stand beside a digit when they are months. */
const MONTHS = MONTH_PATTERN.split("|")
  .filter((name) => name.length >= 4)
  .join("|");
const CHINESE =
  "[零〇一二两三四五六七八九十百千万亿]{2,}|[二两三四五六七八九十百千万亿半][成倍折年月日号天周季个名家座吨元人起项条%％]|一[成倍亿万千百年月日号季周吨%％]|[上下本]月|[上下]半年|年[初中底末]|季度";
const ALONE = (words: string) => `(?<![\\p{L}\\p{N}])(?:${words})(?![\\p{L}\\p{N}])`;

const baseLanguage = (language: string | null) => language?.toLowerCase().split(/[-_]/)[0] ?? "";
/** Whether the number words of this language are read: where they are not, a figure written out in words is not found. */
export const wordsRead = (language: string | null) => baseLanguage(language) in WORDS;

/**
 * Where a text states a number or a date, as [start, end) in order: every run of digits, Chinese numerals, the
 * language's number words, month names, and the words that place a day or a year relative to the article's own. It
 * reads more than the figure check does, never less, and knows nothing of the copy: what a judge is shown must not
 * depend on what the program made of it.
 */
export function figureMarks(text: string, language: string | null): Array<[number, number]> {
  const words = WORDS[baseLanguage(language)];
  const patterns = [
    /[0-9０-９][0-9０-９.,，．]*/gu,
    new RegExp(CHINESE, "gu"),
    new RegExp(ALONE(MONTHS), "giu"),
    // The English month, told from the verb by its capital.
    /(?<![\p{L}\p{N}])May(?![\p{L}\p{N}])/gu,
    new RegExp(RELATIVE_DAY.source, "giu"),
    new RegExp(RELATIVE_YEAR.source, "giu"),
    ...(words ? [new RegExp(ALONE(words), "giu")] : []),
  ];
  const marks: Array<[number, number]> = [];
  for (const pattern of patterns) for (const match of text.matchAll(pattern)) marks.push([match.index, match.index + match[0].length]);
  return marks.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
}

/** Characters kept on each side of a mark; marks whose windows touch or nearly touch share one stretch. */
const WINDOW = 120;
const JOIN = 24;
/** How far an edge moves out to stop at the end of a sentence rather than inside one. */
const REACH = 80;
/** A stretch grows no longer than about this: a passage dense with figures becomes several, so some of it can always be kept. */
const STRETCH = 1_000;
/** The most of one original a set keeps, in characters: pieces for checking figures, never the article. */
export const PASSAGE_CHARS = 6_000;

/** Whether the character at `at` ends a sentence: a full stop counts before a space, never inside 4.4 or U.S.A. */
const endsSentence = (text: string, at: number) => {
  const c = text[at];
  return c !== undefined && ("。！？!?；;\n".includes(c) || (c === "." && /\s/.test(text[at + 1] ?? " ")));
};
/** The start moved back to just after the closest sentence end within reach; else left where it is. */
function sentenceStart(text: string, at: number): number {
  for (let i = at; i > Math.max(0, at - REACH); i--) if (endsSentence(text, i - 1)) return i;
  return at <= REACH ? 0 : at;
}
/** The end moved on to just after the closest sentence end within reach; else left where it is. */
function sentenceEnd(text: string, at: number): number {
  for (let i = at; i < Math.min(text.length, at + REACH); i++) if (endsSentence(text, i)) return i + 1;
  return at + REACH >= text.length ? text.length : at;
}

/** The stretches of a text around its marks, in order and apart, each ending at sentence ends where one is near. */
export function windowsOf(text: string, language: string | null): Array<[number, number]> {
  const rough: Array<[number, number]> = [];
  for (const [start, end] of figureMarks(text, language)) {
    const from = Math.max(0, start - WINDOW),
      to = Math.min(text.length, end + WINDOW);
    const last = rough.at(-1);
    if (!last || from > last[1] + JOIN) rough.push([from, to]);
    else if (to <= last[1]) continue;
    else if (to - last[0] <= STRETCH) last[1] = to;
    else rough.push([last[1], to]);
  }
  const out: Array<[number, number]> = [];
  let floor = 0;
  for (const [from, to] of rough) {
    const start = Math.max(floor, sentenceStart(text, from));
    const end = Math.max(start, sentenceEnd(text, to));
    if (end > start) out.push([start, end]);
    floor = Math.max(floor, end);
  }
  return out;
}

/** A digit run as it is compared: one form of every digit, no separators, no zeros at either end (4.400 and 44 are one). */
const significant = (run: string) =>
  run
    .normalize("NFKC")
    .replace(/[^0-9]/g, "")
    .replace(/^0+|0+$/g, "") || "0";
const digitRuns = (text: string) => new Set([...text.normalize("NFKC").matchAll(/[0-9][0-9.,]*/g)].map((match) => significant(match[0])));

export interface Passage {
  /** Which text of the original: its title, its body as the writer was shown it, or the feed's summary shown instead of an unusable body. */
  from: "title" | "body" | "feed";
  text: string;
}

/**
 * What a judge is shown of an original: its title whole, then every stretch of the other texts that states a number or
 * a date. Kept under PASSAGE_CHARS; where the stretches come to more, those sharing a digit run with the copy are kept
 * first (then the others, each in the order of the text) and `truncated` says the rest was left out, so a figure the
 * judge cannot find may be in what is not shown. `copy` only orders what is kept: it never adds or removes a stretch
 * of an original that fits.
 */
export function passagesOf(texts: readonly string[], language: string | null, copy: string): { passages: Passage[]; truncated: boolean } {
  const [title = "", body = "", feed = ""] = texts;
  const passages: Passage[] = title.trim() ? [{ from: "title", text: title.trim() }] : [];
  const wanted = digitRuns(copy);
  const stretches = (
    [
      ["body", body],
      ["feed", feed],
    ] as const
  ).flatMap(([from, text], part) =>
    windowsOf(text, language).map(([start, end], index) => {
      const cut = text.slice(start, end).trim();
      const shown = `${start > 0 ? "…" : ""}${cut}${end < text.length ? "…" : ""}`;
      return { from, part, index, text: shown, shared: [...digitRuns(cut)].some((run) => wanted.has(run)) };
    }),
  );
  let room = PASSAGE_CHARS - passages.reduce((sum, passage) => sum + passage.text.length, 0);
  const kept = new Set<(typeof stretches)[number]>();
  for (const stretch of [...stretches.filter((s) => s.shared), ...stretches.filter((s) => !s.shared)]) {
    if (stretch.text.length > room) continue;
    room -= stretch.text.length;
    kept.add(stretch);
  }
  for (const stretch of stretches) if (kept.has(stretch)) passages.push({ from: stretch.from, text: stretch.text });
  return { passages, truncated: kept.size < stretches.length };
}

/**
 * The order copies are numbered and drawn in: by a hash of the batch and the article, so the same window always gives
 * the same set, nobody chooses which copies are in it, and a copy's number says nothing of what the program found.
 */
export function drawOrder(batch: string, ids: readonly string[]): string[] {
  const key = (id: string) => createHash("sha256").update(`figures:${batch}:${id}`).digest("hex");
  return [...new Set(ids)]
    .map((id) => ({ id, key: key(id) }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((entry) => entry.id);
}

/** The Beijing days a window covers, as the batch's name: 20261216-20261222 for the week from the 16th to the 22nd. */
export function batchName(since: Date, until: Date): string {
  const day = (at: Date) => new Date(at.getTime() + 8 * 3_600_000).toISOString().slice(0, 10).replaceAll("-", "");
  return `${day(since)}-${day(new Date(until.getTime() - 1))}`;
}

/**
 * What the program's findings say to the two questions: any finding says the copy has a figure that is not the
 * original's; a finding of a misread scale says so of the first question too. The check calls a scale misread only
 * where both sides write a scale word, and many an amount off by a scale it finds merely absent from the original, so
 * what it catches of the first kind shows in full only under the second question. `hard` counts what the check calls
 * probably wrong, `all` its unsure findings too. The program answers "yes" where it has a finding and nothing where
 * it has none: it does not vouch for the rest.
 */
export function toldBy(findings: readonly FigureFinding[]): Record<"hard" | "all", Record<Question, boolean>> {
  const told = (found: readonly FigureFinding[]) => ({ scale: found.some((f) => f.problem === "scale_mismatch"), any: found.length > 0 });
  return { hard: told(findings.filter((f) => f.class === "hard")), all: told(findings) };
}

/** One copy of the set with what a judge is shown of its original. Internal material: titles and text of the sources. */
export interface FigureMaterial {
  material: string;
  article_id: string;
  source: string;
  url: string;
  language: string | null;
  /** The article's own date as the writer was shown it. */
  source_date: string | null;
  /** What readers are shown: the Chinese title, summary and reason, and the date of the fact. */
  copy: { title: string; summary: string | null; reason: string | null; fact_date: string | null };
  passages: Passage[];
  /** A figure the judge cannot find may still be the original's: more stated figures than a set keeps. */
  truncated: boolean;
  /** The same, because the body was not stored whole. */
  partial: boolean;
  /** The same, because the writer was also sent the article's first image. */
  image: boolean;
  /** The same, because numbers written out in words are not found in this language. */
  words_unread: boolean;
}

export interface DrawnCopy extends Omit<FigureMaterial, "material"> {
  verdict: "ok" | "soft" | "hard";
  findings: FigureFinding[];
}

export interface SetSummary {
  batch: string;
  since: string;
  until: string;
  snapshot_at: string;
  /** Featured copies first released in the window that readers can see now. */
  featured: number;
  /** Those left out, by why: nothing of them is in the set. */
  left_out: Record<string, number>;
  /** Copies a judge can be shown, and how many of them the set holds. */
  usable: number;
  drawn: number;
  recipe: string;
}

const lines = (rows: readonly unknown[]) => rows.map((row) => `${JSON.stringify(row)}\n`).join("");
export const materialId = (index: number) => `F${String(index + 1).padStart(4, "0")}`;

/**
 * The files of one set, from its copies in draw order. items.jsonl, materials.jsonl and set.json are what a judge
 * opens; the recorded.*.jsonl files and checker.jsonl hold what the program found and are opened only after the
 * judge's own answers are committed (the evaluation repository's README).
 */
export function setFiles(summary: SetSummary, copies: readonly DrawnCopy[]): Record<string, string> {
  const materials = copies.map(({ verdict: _verdict, findings: _findings, ...shown }, index) => ({ material: materialId(index), ...shown }));
  const items = materials.flatMap(({ material }) =>
    QUESTIONS.map((question) => ({ item: `${material}-${question}`, critical: question === "scale", material, question, options: OPTIONS })),
  );
  const told = copies.map((copy) => toldBy(copy.findings));
  const recorded = (answer: (index: number, question: Question) => string | null) =>
    lines(materials.flatMap(({ material }, index) => QUESTIONS.map((question) => ({ item: `${material}-${question}`, answer: answer(index, question) }))));
  return {
    "set.json": `${JSON.stringify(
      {
        set: "figures",
        kind: "facts",
        title: `数字和日期：${summary.batch} 放出的精选稿对原文（${summary.drawn} 篇，每篇两问）`,
        ...summary,
      },
      null,
      2,
    )}\n`,
    "items.jsonl": lines(items),
    "materials.jsonl": lines(materials),
    // The site as it stands: every copy was published as right.
    "recorded.published.jsonl": recorded(() => "no"),
    "recorded.checker-hard.jsonl": recorded((index, question) => (told[index]!.hard[question] ? "yes" : null)),
    "recorded.checker-all.jsonl": recorded((index, question) => (told[index]!.all[question] ? "yes" : null)),
    "checker.jsonl": lines(copies.map((copy, index) => ({ material: materialId(index), verdict: copy.verdict, findings: copy.findings }))),
  };
}

/** Counts only: what may go on the public board. */
export function summaryLines(summary: SetSummary): string[] {
  const left = Object.entries(summary.left_out).filter(([, count]) => count > 0);
  return [
    `数字和日期抽题 ${summary.batch}（只读，${summary.since} 至 ${summary.until}）`,
    `  窗口内放出、读者现在看得到的精选稿：${summary.featured} 篇`,
    ...(left.length ? [`  没出题的：${left.map(([why, count]) => `${LEFT_OUT[why] ?? why} ${count}`).join("；")}`] : []),
    `  出题：${summary.drawn} 篇（可出题 ${summary.usable} 篇），每篇两问`,
  ];
}

/** Why a featured copy is not in a set, as the summary prints it. */
export const LEFT_OUT: Record<string, string> = {
  post: "帖子原文",
  no_permit: "来源现在不许外传或留存正文",
  missing: "稿件或判定已不在",
  not_judged: "判定不完整",
  superseded: "判定已被新的取代",
  stale: "原文在判定后变了",
};
