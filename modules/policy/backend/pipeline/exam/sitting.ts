/**
 * One sitting of the policy exam (TASK-1060): every document of the paper goes through the programs that make its page,
 * the invigilator answers the questions from that page alone, and the answers are held against the standard ones. Two
 * false pages per round tell whether the invigilator was awake (controls.ts). No model, database or file is touched
 * here: both come in as ports, the command's (scripts/policy-exam.ts) or a test's.
 */
import { mapLimit } from "@amp/backend/lib/concurrency";
import { alteredPage, draw, foreign, swapPartner } from "./controls.ts";
import { type Outcome, type PageLine, type Reading, majority, outcomeOf, readReply, type Sheet, sheetOf } from "./invigilator.ts";
import { noise, type Paper, type PaperDocument, type PaperItem } from "./paper.ts";

/** `state`: whether the page carries the full interpretation or only the basic facts, and why; `notes`: what got lost while it was made. */
export type ExamPage = ({ shown: true; lines: PageLine[] } | { shown: false }) & { state: string; notes?: readonly string[] };

export interface ExamPorts {
  /** What the site would put before a reader for this document, made anew from its originals each round. */
  page(document: PaperDocument, round: number): Promise<ExamPage>;
  /** The invigilator's answer to one sheet, parsed; null when no JSON came back. `asking` tells one asking from the next. */
  ask(payload: Sheet["payload"], asking: string): Promise<unknown>;
}

/** One question as answered: by the page, or by the site keeping the document out. */
export interface Answered {
  item: string;
  document: string;
  aspect: PaperItem["aspect"];
  critical: boolean;
  outcome: Outcome;
  /** The option a reader would choose; “other” when the page says something no option says; null when it does not say. */
  answer: string | null;
  /** Every reading of it: one, or three where the first was wrong. Empty when nobody had to be asked. */
  readings: Reading[];
}
export interface Tally {
  right: number;
  wrong: string[];
  untold: string[];
}
export interface Controls {
  /** Questions asked of a page whose answer had been changed, and those the invigilator did not mark wrong. */
  altered: { asked: number; missed: string[] };
  /** Questions asked of another document's page, and those answered right all the same. */
  swapped: { asked: number; missed: string[] };
}
export type Verdict = "passed" | "failed" | "void";
export interface Round {
  round: number;
  pages: Array<{ document: string; shown: boolean; state: string; notes: readonly string[]; lines: PageLine[] }>;
  answers: Answered[];
  critical: Tally;
  other: Tally;
  /** The share of all questions the pages answered, rightly or wrongly. */
  told: number;
  controls: Controls;
  verdict: Verdict;
  /** Why it did not pass, in words for the report. */
  reasons: string[];
}
export interface Sitting {
  fingerprint: string;
  documents: string[];
  verdict: Verdict;
  rounds: Round[];
}
export interface SittingOptions {
  /** Only these documents: a spot check, or a look at one of them. */
  documents?: readonly string[];
  /** Fewer or more rounds than the paper's line asks for. */
  rounds?: number;
  /** Goes on after a round that did not pass, to see all there is to see. */
  exhaustive?: boolean;
  concurrency?: number;
}

/** The false pages of one round: how many, how many questions each, and how many altered answers a round needs to count. */
const FALSE_PAGES = 6;
const FALSE_QUESTIONS = 3;
const FEWEST_ALTERED = 6;

/** No usable answer came back from the invigilator, asked twice: what the pages are worth stays unknown. */
class Unanswered extends Error {}

async function ask(ports: ExamPorts, lines: readonly PageLine[], questions: readonly PaperItem[], asking: string, turn = 0): Promise<Map<string, Reading>> {
  const sheet = sheetOf(lines, questions, turn);
  let refused = "";
  for (const attempt of [asking, `${asking}/again`]) {
    const reply = await ports.ask(sheet.payload, attempt);
    try {
      return readReply(reply, sheet);
    } catch (error) {
      refused = error instanceof Error ? error.message : String(error);
    }
  }
  throw new Unanswered(`${asking}: ${refused.slice(0, 200)}`);
}

/** Asks once; what comes out doubtful is asked twice more with the letters dealt anew, and two of three decide. */
async function settled(ports: ExamPorts, lines: readonly PageLine[], questions: readonly PaperItem[], asking: string, doubtful: (outcome: Outcome) => boolean) {
  const turns = questions.length ? [await ask(ports, lines, questions, `${asking}/1`)] : [];
  const again = questions.filter((question) => doubtful(outcomeOf(turns[0]!.get(question.item)!, question.answer)));
  if (again.length) turns.push(await ask(ports, lines, again, `${asking}/2`, 1), await ask(ports, lines, again, `${asking}/3`, 2));
  return questions.map((question) => {
    const readings = turns.flatMap((turn) => turn.get(question.item) ?? []);
    const [first, second, third] = readings.map((reading) => outcomeOf(reading, question.answer));
    return { question, readings, outcome: second && third ? majority([first!, second, third]) : first! };
  });
}

/** The answer on record: of the readings that came out as the question did, the first. */
function answerOf(outcome: Outcome, readings: readonly Reading[], answer: string): string | null {
  if (outcome === "right") return answer;
  if (outcome === "untold") return null;
  return readings.find((reading) => outcomeOf(reading, answer) === "wrong" && reading.option)?.option ?? "other";
}

/** A document the site keeps out: that is the answer to whether it belongs, and it leaves every other question untold. */
function keptOut(questions: readonly PaperItem[]): Answered[] {
  return questions.map((question) => ({
    item: question.item,
    document: question.document,
    aspect: question.aspect,
    critical: question.critical,
    outcome: question.excluded === undefined ? "untold" : question.excluded === question.answer ? "right" : "wrong",
    answer: question.excluded ?? null,
    readings: [],
  }));
}

async function answersOf(paper: Paper, ports: ExamPorts, document: string, page: ExamPage, round: number): Promise<Answered[]> {
  const questions = paper.items.filter((row) => row.document === document);
  if (!page.shown) return keptOut(questions);
  const belongs = !noise(paper, document);
  // A document that does not belong and is shown all the same: that is the mistake, whatever its page says.
  const asked = belongs ? questions : questions.filter((question) => question.excluded === undefined);
  const settledAnswers = await settled(ports, page.lines, asked, `r${round}/${document}`, (outcome) => outcome === "wrong");
  return [
    ...questions
      .filter((question) => !asked.includes(question))
      .map((question): Answered => ({ ...base(question), outcome: "wrong", answer: "other", readings: [] })),
    ...settledAnswers.map(
      ({ question, outcome, readings }): Answered => ({ ...base(question), outcome, answer: answerOf(outcome, readings, question.answer), readings }),
    ),
  ];
}
const base = ({ item, document, aspect, critical }: PaperItem) => ({ item, document, aspect, critical });

/** Puts the false pages before the invigilator: questions the real pages answered right, and pages of other documents. */
async function control(
  paper: Paper,
  ports: ExamPorts,
  answers: readonly Answered[],
  pages: ReadonlyMap<string, readonly PageLine[]>,
  round: number,
  concurrency: number,
): Promise<Controls> {
  const seed = `${paper.fingerprint}/${round}`;
  const item = new Map(paper.items.map((row) => [row.item, row]));
  const probes = new Map<string, Array<PaperItem & { quotes: string[] }>>();
  for (const row of answers) {
    if (row.outcome !== "right" || (row.aspect !== "date" && row.aspect !== "amount")) continue;
    const quotes = row.readings.filter((reading) => reading.option === row.answer).flatMap((reading) => reading.quotes);
    if (quotes.length) probes.set(row.document, [...(probes.get(row.document) ?? []), { ...item.get(row.item)!, quotes }]);
  }
  const altered = draw(
    [...probes].flatMap(([document, rows]) => {
      const page = alteredPage(pages.get(document)!, rows);
      const questions = draw(page.items, FALSE_QUESTIONS, seed, (id) => id).map((id) => item.get(id)!);
      return questions.length ? [{ document, lines: page.lines, questions }] : [];
    }),
    FALSE_PAGES,
    `${seed}/altered`,
    (page) => page.document,
  );
  const swapped = draw([...pages.keys()], pages.size, `${seed}/swapped`, (document) => document)
    .flatMap((document) => {
      const partner = swapPartner(document, pages);
      if (partner === null) return [];
      const [own, other] = [pages.get(document)!, pages.get(partner)!];
      const questions = draw(
        paper.items.filter((row) => row.document === document && row.critical && foreign(row, own, other)),
        FALSE_QUESTIONS,
        seed,
        (row) => row.item,
      );
      return questions.length ? [{ document, lines: other, questions }] : [];
    })
    .slice(0, FALSE_PAGES);
  const missed = async (kind: "altered" | "swapped", missing: (outcome: Outcome) => boolean) => {
    const falsePages = kind === "altered" ? altered : swapped;
    const results = await mapLimit(falsePages, concurrency, (page) =>
      settled(ports, page.lines, page.questions, `r${round}/${kind}/${page.document}`, missing),
    );
    return {
      asked: results.flat().length,
      missed: results.flat().flatMap(({ question, outcome }) => (missing(outcome) ? [question.item] : [])),
    };
  };
  return {
    altered: await missed("altered", (outcome) => outcome !== "wrong"),
    swapped: await missed("swapped", (outcome) => outcome === "right"),
  };
}

const tally = (answers: readonly Answered[]): Tally => ({
  right: answers.filter((row) => row.outcome === "right").length,
  wrong: answers.filter((row) => row.outcome === "wrong").map((row) => row.item),
  untold: answers.filter((row) => row.outcome === "untold").map((row) => row.item),
});
const percent = (share: number) => `${(share * 100).toFixed(1)}%`;

/** Holds one round against the paper's line. */
export function gradeRound(paper: Pick<Paper, "line">, answers: readonly Answered[], controls: Controls) {
  const { line } = paper;
  const critical = tally(answers.filter((row) => row.critical));
  const other = tally(answers.filter((row) => !row.critical));
  const told = answers.length ? 1 - (critical.untold.length + other.untold.length) / answers.length : 0;
  const missed = [...controls.altered.missed, ...controls.swapped.missed];
  const short = [
    critical.wrong.length > line.critical_wrong && `关键题错 ${critical.wrong.length} 道，合格线是最多 ${line.critical_wrong} 道`,
    other.wrong.length > line.other_wrong && `其他题错 ${other.wrong.length} 道，合格线是最多 ${line.other_wrong} 道`,
    told < line.told && `只讲到 ${percent(told)}，合格线是至少 ${percent(line.told)}`,
  ].filter((reason): reason is string => !!reason);
  const verdict: Verdict = missed.length
    ? "void"
    : short.length
      ? "failed"
      : controls.altered.asked < FEWEST_ALTERED || !controls.swapped.asked
        ? "void"
        : "passed";
  const reasons = missed.length
    ? [`假卷有 ${missed.length} 道没认出来（${missed.join("、")}），这一轮作废`, ...short]
    : verdict === "void"
      ? [`改错的假卷只凑出 ${controls.altered.asked} 道，不够判断监考有没有认真看，这一轮作废`]
      : short;
  return { critical, other, told, verdict, reasons };
}

async function sitRound(paper: Paper, ports: ExamPorts, documents: readonly PaperDocument[], round: number, concurrency: number): Promise<Round> {
  const pages: Round["pages"] = [];
  const answers: Answered[] = [];
  let controls: Controls = { altered: { asked: 0, missed: [] }, swapped: { asked: 0, missed: [] } };
  let unanswered: string | null = null;
  try {
    await mapLimit(documents, concurrency, async (document) => {
      const page = await ports.page(document, round);
      pages.push({ document: document.document, shown: page.shown, state: page.state, notes: page.notes ?? [], lines: page.shown ? page.lines : [] });
      answers.push(...(await answersOf(paper, ports, document.document, page, round)));
    });
    const shown = new Map(pages.filter((page) => page.shown).map((page) => [page.document, page.lines]));
    controls = await control(paper, ports, answers, shown, round, concurrency);
  } catch (error) {
    if (!(error instanceof Unanswered)) throw error;
    unanswered = error.message;
  }
  // As they stand on the paper, whichever came back first.
  const order = new Map(paper.items.map((row, index) => [row.item, index]));
  answers.sort((a, b) => order.get(a.item)! - order.get(b.item)!);
  pages.sort((a, b) => a.document.localeCompare(b.document));
  const graded = gradeRound(paper, answers, controls);
  if (unanswered !== null)
    return { round, pages, answers, controls, ...graded, verdict: "void", reasons: [`监考两次都没有交出可用的答卷，这一轮作废（${unanswered}）`] };
  return { round, pages, answers, controls, ...graded };
}

/**
 * Sits the paper: as many rounds as its line asks for, each made from the originals again, all of which have to pass.
 * It stops at the first that does not, because nothing after it could make the sitting pass.
 */
export async function sit(paper: Paper, ports: ExamPorts, options: SittingOptions = {}): Promise<Sitting> {
  const chosen = options.documents ? new Set(options.documents) : null;
  const documents = paper.documents.filter((row) => !chosen || chosen.has(row.document));
  const unknown = options.documents?.find((id) => !documents.some((row) => row.document === id));
  if (unknown !== undefined || !documents.length) throw new Error(`the paper has no document ${unknown ?? ""}`);
  const part: Paper = chosen ? { ...paper, items: paper.items.filter((row) => chosen.has(row.document)) } : paper;
  const wanted = options.rounds ?? paper.line.rounds;
  const rounds: Round[] = [];
  for (let round = 1; round <= wanted; round++) {
    const result = await sitRound(part, ports, documents, round, options.concurrency ?? 4);
    rounds.push(result);
    if (result.verdict !== "passed" && !options.exhaustive) break;
  }
  return {
    fingerprint: paper.fingerprint,
    documents: documents.map((row) => row.document),
    verdict: rounds.some((round) => round.verdict === "failed")
      ? "failed"
      : rounds.length === wanted && rounds.every((round) => round.verdict === "passed")
        ? "passed"
        : "void",
    rounds,
  };
}
