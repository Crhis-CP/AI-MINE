/**
 * When a document was made, when it begins to apply and when it ends, and which others it changes, as far as its own words
 * say it (TASK-0576, TASK-1064). The reader of each legal system (ar-lifecycle.ts, zh-lifecycle.ts) fills it in by rules;
 * what a rule does not find is null, never a guess.
 */
export type ReadDate = { date: string; raw: string };
/** Words of the text and where in it they begin; long ones are cut short. */
export type Clause = { raw: string; at: number };
export type CitedTarget = {
  relation: "updates" | "repeals";
  /** As readers see it: “Ley N° 24.196”, “Decreto N° 456/1997”, “《……办法》（国土资发〔2010〕5号）”. */
  citation: string;
  /** Its articles or annexes that are meant, as the pages name them (“第5条”), SOME_ARTICLES or AS_WRITTEN; null where all of it is. */
  clauses: string[] | null;
  /** The sentence that states it (at most 200 characters), and where that begins. */
  quote: string;
  at: number;
};
export type Lifecycle = {
  sanction: ReadDate | null;
  promulgation: (ReadDate & { tacit: boolean }) | null;
  /** The day the document itself bears: the place and date heading a decree, the date under a Chinese notice. */
  signature: ReadDate | null;
  publication: ReadDate | null;
  /**
   * stated: the words name the day, or that of publication. counted: worked out from the words and a day we know, as `how`
   * tells in Chinese. legal_default: the words are silent and the law fills in; there is no clause, `raw` is the publication.
   */
  vigencia: (ReadDate & { at: number; basis: "stated" | "counted" | "legal_default"; how: string | null }) | null;
  /**
   * The clause on the beginning, where no day follows from it (“a los DIEZ (10) días hábiles contados a partir de su
   * publicación”): in Chinese where a rule reads it, and a day by which it has begun whatever the holidays.
   */
  begins: (Clause & { zh: string | null; by: string | null }) | null;
  /** That not all of it has the time told: an article with a later day, an exception, effect on what was before. */
  apart: boolean;
  /**
   * How long it applies, and its last day, written or counted (`how`). Without `zh` its words speak of an end, or of
   * something on which it depends, that no rule here reads: nobody may say then that it is still in force.
   */
  validity: (Clause & { zh: string | null; until: string | null; how: string | null }) | null;
  /** Until when anyone may comment, in Chinese and as a day, written or counted (`how`), and where to. */
  comment: (Clause & { zh: string; from: string | null; until: string | null; how: string | null; where: string[] }) | null;
  targets: CitedTarget[];
};
/** Part of a document, where the words do not say which. */
export const SOME_ARTICLES = "部分条文";
/** Said to be ended, with words behind it that may leave some of it in force: how much, only the original tells. */
export const AS_WRITTEN = "范围见原文";
/** The annex a clause is in, “附件一” of “附件一第3条”; empty for one of the document itself. */
const annexOf = (clause: string) => clause.match(/^附件.*?(?=第)/u)?.[0] ?? "";
/**
 * The parts in one phrase, “第3条、第8条”, of many the first `most`; null where all of the document is meant. Those of an
 * annex stand behind the document's own and name it once: “第5条、附件一第3条、第47条”.
 */
export function partTold(clauses: CitedTarget["clauses"], most = 4): string | null {
  if (!clauses) return null;
  if (clauses.includes(AS_WRITTEN)) return AS_WRITTEN;
  const named = clauses.filter((one) => one !== SOME_ARTICLES).sort((a, b) => Number(!!annexOf(a)) - Number(!!annexOf(b)));
  if (!named.length) return SOME_ARTICLES;
  const told = named
    .slice(0, most)
    .map((clause, at) => (annexOf(clause) && annexOf(clause) === annexOf(named[at - 1] ?? "") ? clause.slice(annexOf(clause).length) : clause));
  return told.join("、") + (named.length > most ? "等" : named.length < clauses.length ? `等${SOME_ARTICLES}` : "");
}
/** What the readers fill in only where the text has it. */
export const NOTHING_READ: Lifecycle = {
  sanction: null,
  promulgation: null,
  signature: null,
  publication: null,
  vigencia: null,
  begins: null,
  apart: false,
  validity: null,
  comment: null,
  targets: [],
};
/** “2026年6月8日” */
export const spoken = (date: string) => date.replace(/^(\d{4})-0?(\d+)-0?(\d+)$/, "$1年$2月$3日");
/** A span as the text gives it, with its last day and in what way that was counted. */
export const lasting = (n: number, unit: string, until: string | null, counted: string) => ({
  zh: `有效期 ${n} ${unit}`,
  until,
  how: until && `推算：原文写的是有效期 ${n} ${unit}，${counted}`,
});
export const clip = (value: string, max = 200) => (value.length <= max ? value : `${value.slice(0, max - 1)}…`);
