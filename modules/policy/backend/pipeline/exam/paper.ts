/**
 * A policy exam paper (法规题库, TASK-1060): official originals, questions about the facts they state, and the answers the
 * judges read in them. The files live in the private evaluation repository (exams/policy/<batch>/); this takes their text,
 * and refuses a paper with a hole in it before anybody sits it. It opens no file itself.
 */
import { z } from "zod";
import { sha256, stableJson } from "@amp/backend/lib/ids";
import { latestAnswers, settleFact } from "@amp/backend/pipeline/accuracy/exam";

/** The questions one wrong answer to which can cost a reader dearly: dates, amounts, and whether the document is in force. */
const CRITICAL = ["date", "amount", "stage"];
const Aspect = z.enum(["stage", "date", "amount", "who", "change", "duty", "exception", "point", "relevance"]);
const Text = z.string().trim().min(1);
const Day = z.iso.date().nullable();

export const PassLine = z.strictObject({
  /** The most wrong answers one round may have among the critical questions, and among the others. */
  critical_wrong: z.number().int().min(0),
  other_wrong: z.number().int().min(0),
  /** The least share of all questions the page has to answer. */
  told: z.number().min(0).max(1),
  /** Rounds in a row, each from the originals again, that all have to pass. */
  rounds: z.number().int().min(1).max(5),
});
export type PassLine = z.infer<typeof PassLine>;
/** The line the Owner approved on 2026-12-22, which the database holds every sitting to: a paper may ask for more, never for less. */
export const LOOSEST: PassLine = { critical_wrong: 0, other_wrong: 1, told: 0.8, rounds: 2 };
export const looser = (line: PassLine, than: PassLine): boolean =>
  line.critical_wrong > than.critical_wrong || line.other_wrong > than.other_wrong || line.told < than.told || line.rounds < than.rounds;

const SetFile = z.object({
  set: z.literal("policy"),
  batch: Text,
  kind: z.literal("facts"),
  title: Text,
  country: z.string().regex(/^[A-Z]{2}$/),
  /** The day the originals were fetched and the answers read: the paper is always sat as if it were that day. */
  snapshot_at: z.iso.date(),
  line: PassLine,
});
const OriginalFile = z.strictObject({
  role: z.enum(["body", "annex", "image", "scan"]),
  path: Text.refine((value) => !value.startsWith("/") && !value.split("/").includes(".."), "a path inside the paper's own directory"),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().positive(),
});
const DocumentRow = z.object({
  document: z.string().regex(/^[a-z0-9-]+$/),
  title: Text,
  number: Text.nullable(),
  authority: Text,
  signed_on: Day,
  published_on: Day,
  url: z.url({ protocol: /^https?$/ }),
  files: z.array(OriginalFile).min(1),
});
const ItemRow = z.object({
  item: Text,
  document: Text,
  aspect: Aspect,
  critical: z.boolean(),
  ask: Text,
  options: z.record(z.string().regex(/^[A-Z]$/), Text).refine((value) => Object.keys(value).length >= 2, "at least two options"),
  /** For “该不该收”: the option that is on record while the site keeps the document out. */
  excluded: z.string().optional(),
});
const LabelRow = z.object({
  item: Text,
  judge: Text,
  answer: Text,
  /** The words of the original that settle it, verbatim, and which of its files they are in. */
  quotes: z.array(Text),
  where: z.enum(["body", "annex", "image", "scan", "absent"]),
});
type LabelRow = z.infer<typeof LabelRow>;

export type PaperFile = z.infer<typeof OriginalFile>;
export type PaperDocument = z.infer<typeof DocumentRow>;
export type PaperItem = z.infer<typeof ItemRow> & {
  /** The standard answer: one of the options. */
  answer: string;
};
export interface Paper {
  batch: string;
  title: string;
  country: string;
  /** The day it is sat on, whenever that is: a date that had not come when the answers were read has not come. */
  day: string;
  line: PassLine;
  documents: PaperDocument[];
  items: PaperItem[];
  /** Whether some answer rests on one judge alone; the Owner's approval of the whole paper settles those (TASK-1061). */
  provisional: boolean;
  /** The words each answer rests on, for the check against the originals. */
  quotes: Array<{ item: string; document: string; where: LabelRow["where"]; quotes: string[] }>;
  /** Changes when a question, an option, an answer, an original, the day it was published or the pass line does. */
  fingerprint: string;
}

/** The text of a paper's files; `labels` by the judge the file is named for. */
export interface PaperText {
  set: string;
  documents: string;
  items: string;
  labels: Record<string, string>;
}

function rows<T>(name: string, text: string, schema: z.ZodType<T>): T[] {
  return text.split("\n").flatMap((line, index) => {
    if (!line.trim()) return [];
    try {
      return [schema.parse(JSON.parse(line))];
    } catch (error) {
      throw new Error(`${name}:${index + 1}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
}
const twice = (values: readonly string[]) => values.find((value, index) => values.indexOf(value) !== index);

export function readPaper(text: PaperText): Paper {
  const fail = (where: string, message: string): never => {
    throw new Error(`${where}: ${message}`);
  };
  const set = SetFile.parse(JSON.parse(text.set));
  const documents = rows("documents.jsonl", text.documents, DocumentRow);
  const items = rows("items.jsonl", text.items, ItemRow);
  if (!documents.length || !items.length) fail(set.batch, "a paper needs documents and questions");
  const again = twice(documents.map((row) => row.document)) ?? twice(documents.map((row) => row.url)) ?? twice(items.map((row) => row.item));
  if (again) fail(set.batch, `${again} appears twice`);
  for (const document of documents)
    if (document.files.filter((file) => file.role === "body").length !== 1) fail(document.document, "exactly one of its files is the official page");
  const known = new Set(documents.map((row) => row.document));
  for (const row of items) {
    if (!known.has(row.document) || !row.item.startsWith(`${row.document}/`)) fail(row.item, "names no document of the paper");
    if (row.critical !== CRITICAL.includes(row.aspect)) fail(row.item, `${row.aspect} questions are ${row.critical ? "not " : ""}critical`);
    if (row.excluded !== undefined && !(row.excluded in row.options)) fail(row.item, `has no option ${row.excluded}`);
    if ((row.excluded !== undefined) !== (row.aspect === "relevance"))
      fail(row.item, "a question whether a document belongs, and only that one, says what keeping it out answers");
  }
  for (const document of documents) {
    const asked = items.filter((row) => row.document === document.document);
    if (!asked.length) fail(document.document, "has no question");
    if (asked.filter((row) => row.aspect === "relevance").length > 1) fail(document.document, "asks twice whether it belongs");
  }

  const labels = Object.entries(text.labels).flatMap(([judge, file]) => {
    const own = rows(`labels.${judge}.jsonl`, file, LabelRow);
    const other = own.find((row) => row.judge !== judge);
    if (other) fail(`labels.${judge}.jsonl`, `a row is signed ${other.judge}`);
    return own;
  });
  const byItem = latestAnswers(labels, (row) => row.item);
  const stray = [...byItem.keys()].find((item) => !items.some((row) => row.item === item));
  if (stray) fail(stray, "is answered but not asked");
  let provisional = false;
  const settled = items.map((row): PaperItem => {
    const answers = new Map([...(byItem.get(row.item) ?? [])].map(([judge, label]) => [judge, label.answer]));
    for (const answer of answers.values()) if (!(answer in row.options)) fail(row.item, `has no option ${answer}`);
    const key = settleFact(answers);
    if (key.kind === "open") return fail(row.item, "nobody has answered it");
    if (key.kind === "either") return fail(row.item, "the judges answer it differently: correct the question or the answer first");
    provisional ||= key.kind === "single";
    return { ...row, answer: key.answer };
  });
  return {
    batch: set.batch,
    title: set.title,
    country: set.country,
    day: set.snapshot_at,
    line: set.line,
    documents,
    items: settled,
    provisional,
    quotes: items.flatMap((row) =>
      [...(byItem.get(row.item)?.values() ?? [])].map((label) => ({ item: row.item, document: row.document, where: label.where, quotes: label.quotes })),
    ),
    fingerprint: sha256(
      stableJson([
        "policy-exam-paper-2",
        set.batch,
        set.country,
        set.snapshot_at,
        set.line,
        // Everything of a document the program is given: the day it was published moves the dates it works out.
        documents.map(({ document, url, published_on, files }) => ({
          document,
          url,
          published_on,
          files: files.map(({ role, sha256: hash }) => ({ role, sha256: hash })),
        })),
        settled.map(({ item, document, aspect, ask, options, excluded, answer }) => ({
          item,
          document,
          aspect,
          ask,
          options,
          excluded: excluded ?? null,
          answer,
        })),
      ]),
    ),
  };
}

/**
 * What this paper asks less of than the one the Owner approved, in words for whoever loads it; null when it only adds
 * documents and questions or draws the line tighter. That much the approval covers (2026-12-22: “以后加题、收紧不再问；
 * 放宽、删题、改答案或开新国家再问你”).
 */
export function loosened(approved: Paper, next: Paper): string | null {
  if (next.country !== approved.country) return `换了国家：认可的是 ${approved.country}，这一份是 ${next.country}`;
  if (next.day !== approved.day) return `换了日子：认可的按 ${approved.day} 来考，这一份按 ${next.day}`;
  if (looser(next.line, approved.line)) return "合格线比认可的松";
  const original = ({ url, published_on, files }: PaperDocument) => stableJson([url, published_on, files.map((file) => [file.role, file.sha256])]);
  for (const document of approved.documents) {
    const now = next.documents.find((row) => row.document === document.document);
    if (!now) return `少了文书 ${document.document}`;
    if (original(now) !== original(document)) return `文书 ${document.document} 的原件和认可的不一样`;
  }
  const question = ({ document, aspect, ask, options, excluded, answer }: PaperItem) => stableJson([document, aspect, ask, options, excluded ?? null, answer]);
  for (const item of approved.items) {
    const now = next.items.find((row) => row.item === item.item);
    if (!now) return `少了题目 ${item.item}`;
    if (question(now) !== question(item)) return `题目或答案和认可的不一样：${item.item}`;
  }
  return null;
}

/** Whether the document is on the paper to be kept out: a personnel order, a sponsorship, a permit for a slaughterhouse. */
export function noise(paper: Paper, document: string): boolean {
  return paper.items.some((row) => row.document === document && row.excluded !== undefined && row.answer === row.excluded);
}

/** Every original as the paper records it, byte for byte. A changed or missing file is named and refused. */
export function checkOriginals(paper: Paper, read: (file: PaperFile) => Buffer | null): void {
  for (const document of paper.documents)
    for (const file of document.files) {
      const bytes = read(file);
      if (!bytes) throw new Error(`${document.document}: ${file.path} is missing`);
      if (bytes.byteLength !== file.bytes || sha256(bytes) !== file.sha256)
        throw new Error(`${document.document}: ${file.path} is not the file the paper was written from`);
    }
}

/** Words as they compare across a page, its PDF text layer and a transcript: no white space, no width variants, no soft hyphens. */
export const compared = (text: string) => text.normalize("NFKC").replace(/[\s\u00ad\u200b-\u200f\u2060\ufeff]+/gu, "");

/**
 * Whether the words every answer rests on are in the original they are said to be in. `text` gives a file's text, or null
 * where no program reads it (a picture, a scan): those quotes were read by eye and are counted, not checked.
 */
export function checkQuotes(paper: Paper, text: (document: PaperDocument, file: PaperFile) => string | null): { checked: number; byEye: number } {
  const count = { checked: 0, byEye: 0 };
  for (const label of paper.quotes) {
    const document = paper.documents.find((row) => row.document === label.document)!;
    const texts = document.files.map((file) => ({ role: file.role, text: text(document, file) }));
    const readable = texts.flatMap((file) => (file.text === null ? [] : [compared(file.text)]));
    // A quote for “the original does not say” shows what it says instead, wherever that is.
    const unread = texts.some((file) => file.text === null && (label.where === "absent" || file.role === label.where));
    for (const quote of label.quotes) {
      if (readable.some((file) => file.includes(compared(quote)))) count.checked++;
      else if (unread) count.byEye++;
      else throw new Error(`${label.item}: the original does not read “${quote.slice(0, 80)}”`);
    }
  }
  return count;
}
