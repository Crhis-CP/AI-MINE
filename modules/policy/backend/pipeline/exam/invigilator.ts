/**
 * The invigilator of the policy exam (TASK-1060): a model that gets a page's words and multiple-choice questions, and
 * says which option somebody who read that page alone would choose, in the page's own words. It never sees the standard
 * answers, the official text or the name of the document. What it says is checked here: every question answered once,
 * with an option that exists; a quote that is not on the page earns nothing.
 */
import { z } from "zod";
import { compared } from "./paper.ts";

export const INVIGILATOR_PROMPT = "policy-exam";

/** One line of what is read: a page's (reader-text.ts), or an original's when a paper is tried out on its own originals. */
export interface PageLine {
  section: string;
  text: string;
}
export interface Question {
  item: string;
  ask: string;
  options: Record<string, string>;
}
export type Reading = {
  /** option: the page supports one option; other: it says something no option says; conflict: it says two things; silent: it does not say. */
  kind: "option" | "other" | "conflict" | "silent";
  /** The paper's own letter of the option chosen. */
  option: string | null;
  quotes: string[];
  /** What the page says about it, in the invigilator's words: for whoever looks a wrong answer up. */
  says: string;
  /** Whether every quote is on the page, word for word. */
  quoted: boolean;
};

const Reply = z.object({
  answers: z.array(
    z.object({
      id: z.string(),
      quotes: z.array(z.string()).max(8).nullish(),
      says: z.string().nullish(),
      reading: z.enum(["option", "other", "conflict", "silent"]),
      option: z.string().nullish(),
    }),
  ),
});

/** What is sent for one page. The letters are dealt anew each time it is asked, so an answer never rests on a letter's place. */
export interface Sheet {
  payload: { page: string[]; questions: Array<{ id: string; ask: string; options: Record<string, string> }> };
  /** The question behind each id, and the paper's letter behind each letter shown. */
  key: Map<string, { item: string; letters: Record<string, string> }>;
  page: string[];
}

export function sheetOf(lines: readonly PageLine[], questions: readonly Question[], turn: number): Sheet {
  const key: Sheet["key"] = new Map();
  return {
    payload: {
      page: lines.map((line) => `${line.section}｜${line.text.replace(/\s+/gu, " ").trim()}`),
      questions: questions.map((question, index) => {
        const id = `q${index + 1}`;
        const letters = Object.keys(question.options).sort();
        const dealt = letters.map((_, at) => letters[(at + turn) % letters.length]!);
        key.set(id, { item: question.item, letters: Object.fromEntries(letters.map((shown, at) => [shown, dealt[at]!])) });
        return { id, ask: question.ask, options: Object.fromEntries(letters.map((shown, at) => [shown, question.options[dealt[at]!]!])) };
      }),
    },
    key,
    page: lines.map((line) => quotable(line.text)),
  };
}

/** Words as a quote and a page compare: like `compared`, and without the quotation marks and the closing stop a model adds or drops. */
const quotable = (text: string) =>
  compared(text)
    .replace(/["'“”‘’「」『』]/gu, "")
    .replace(/[。.;,、]+$/u, "");
/** A quote shorter than this names no statement (“30”, “施行”). */
const QUOTE_LENGTH = 4;
function onPage(quote: string, page: readonly string[]): boolean {
  // The heading a line stands under is not part of its words, however the model copied it.
  const words = quotable(quote.replace(/^[^｜|]{1,10}[｜|]/u, ""));
  return words.length >= QUOTE_LENGTH && page.some((line) => line.includes(words));
}

/** Holds a reply against its sheet; anything but one usable answer to every question is refused whole. */
export function readReply(value: unknown, sheet: Sheet): Map<string, Reading> {
  const readings = new Map<string, Reading>();
  for (const answer of Reply.parse(value).answers) {
    const question = sheet.key.get(answer.id);
    if (!question) throw new Error(`the invigilator answered ${answer.id}, which was not asked`);
    if (readings.has(question.item)) throw new Error(`the invigilator answered ${answer.id} twice`);
    const option = answer.reading === "option" ? question.letters[answer.option?.trim().toUpperCase() ?? ""] : null;
    if (option === undefined) throw new Error(`the invigilator chose ${answer.option ?? "nothing"} for ${answer.id}, which is no option of it`);
    const quotes = (answer.quotes ?? []).map((quote) => quote.trim()).filter(Boolean);
    readings.set(question.item, {
      kind: answer.reading,
      option,
      quotes,
      says: answer.says?.trim() ?? "",
      quoted: quotes.length > 0 && quotes.every((quote) => onPage(quote, sheet.page)),
    });
  }
  const skipped = [...sheet.key].find(([, question]) => !readings.has(question.item));
  if (skipped) throw new Error(`the invigilator left ${skipped[0]} unanswered`);
  return readings;
}

export type Outcome = "right" | "wrong" | "untold";

/**
 * What a reading amounts to against the standard answer. The right option counts only in the page's own words. A page
 * that says something else, or two things, is wrong whether or not the invigilator quoted it well: that is asked again.
 */
export function outcomeOf(reading: Reading, answer: string): Outcome {
  if (reading.kind === "silent") return "untold";
  if (reading.kind !== "option" || reading.option !== answer) return "wrong";
  return reading.quoted ? "right" : "untold";
}

/** Two of three decide; three different readings leave a wrong answer wrong. */
export function majority(outcomes: readonly [Outcome, Outcome, Outcome]): Outcome {
  return (["right", "untold"] as const).find((outcome) => outcomes.filter((other) => other === outcome).length >= 2) ?? "wrong";
}
