// The exam (TASK-1040): how wrong the system is, read from the truth sets of the private evaluation repository alone.
// Pure arithmetic over judged material; it reads and writes nothing. Three kinds of truth set:
//   yes/no     a judge answers one handbook question per case: the weekly samples E1–E4 (scripts/accuracy-sample.ts)
//   partition  a judge says which real-world event each card reports (docs/05-quality/selection-handbook.md section 6),
//              and any grouping of the same cards is held against it: the one production recorded, or a candidate
//              rule replayed offline
//   facts      every question has one standard answer read in an official original (法规题库, TASK-1060), and what the
//              system told a reader is right, wrong, or does not say
// A reading never waits for a missing party. What two judges or the Owner decided is the reading a verdict may rest
// on; what one judge alone has answered so far is shown beside it as provisional, read as if that judge were right,
// and never backs a verdict.
import { beijingDate } from "@amp/contracts/time";
import { type Interval, type JudgedCase, measure, wilson } from "./metrics.ts";

/** The Owner's answer settles a case alone; any other judge needs a second one who agrees. */
export const OWNER = "owner";

/** The Beijing month a weekly sample is read under: the month its window's last instant falls in (the end itself is exclusive). */
export function sampleMonth(windowEnd: string): string {
  return beijingDate(Date.parse(windowEnd) - 1).slice(0, 7);
}

/**
 * The last row a judge wrote for a unit stands: a judge corrects an answer by adding a row (the evaluation
 * repository keeps the earlier one), never by editing it.
 */
export function latestAnswers<T extends { judge: string }>(rows: readonly T[], unit: (row: T) => string): Map<string, Map<string, T>> {
  const out = new Map<string, Map<string, T>>();
  for (const row of rows) {
    const key = unit(row);
    const byJudge = out.get(key) ?? new Map<string, T>();
    byJudge.set(row.judge, row);
    out.set(key, byJudge);
  }
  return out;
}

export type Settled = { kind: "decided"; judges: readonly [boolean, boolean] } | { kind: "single"; judge: string; answer: boolean } | { kind: "open" };

/**
 * What the answers to one yes/no case amount to. Decided: the Owner answered, or at least two judges did (agreeing
 * makes the case clear, disagreeing makes it "either", which metrics.ts never counts as an error). Single: one judge
 * so far. Open: nobody yet.
 */
export function settle(answers: ReadonlyMap<string, boolean> | undefined): Settled {
  if (!answers?.size) return { kind: "open" };
  const owner = answers.get(OWNER);
  if (owner !== undefined) return { kind: "decided", judges: [owner, owner] };
  const [first, ...rest] = [...answers];
  if (!rest.length) return { kind: "single", judge: first![0], answer: first![1] };
  return { kind: "decided", judges: rest.every(([, answer]) => answer === first![1]) ? [first![1], first![1]] : [true, false] };
}

export interface YesNoCase {
  case: string;
  stratum: string;
  /** Units the stratum holds in all: articles for E1 and E2, events for E3 and E4. */
  population: number;
  /** The system's own answer to the question the judges answer. */
  system: boolean;
}

export interface YesNoAnswer {
  case: string;
  judge: string;
  answer: boolean;
}

export type YesNoMeasure = ReturnType<typeof measure>;

export interface YesNoReading {
  cases: number;
  /** Everyone who answered at least one case. */
  judges: string[];
  /** Cases nobody has answered. */
  open: number;
  /** Cases only one judge has answered so far. */
  single: number;
  /** The cases two judges or the Owner decided: the only reading a verdict may rest on. Null when there is none. */
  decided: YesNoMeasure | null;
  /**
   * Every answered case, the single-judge ones read as if that judge were right. Present only while such cases
   * exist: with a second judge it turns into `decided`. It carries no verdict.
   */
  provisional: Omit<YesNoMeasure, "verdict"> | null;
}

/**
 * The reading of one yes/no measure. Strata and their sizes come from the cases, so every case of a stratum must
 * state the same size; an answer to a case the sample does not hold means the judge read another file, and is refused.
 */
export function readYesNo(cases: readonly YesNoCase[], answers: readonly YesNoAnswer[], target: number): YesNoReading {
  const populations: Record<string, number> = {};
  const ids = new Set<string>();
  for (const c of cases) {
    if (ids.has(c.case)) throw new RangeError(`case ${c.case} appears twice in the sample`);
    ids.add(c.case);
    if ((populations[c.stratum] ?? c.population) !== c.population) throw new RangeError(`stratum ${c.stratum}: its cases state two sizes`);
    populations[c.stratum] = c.population;
  }
  const stray = answers.find((a) => !ids.has(a.case));
  if (stray) throw new RangeError(`${stray.judge} answered ${stray.case}, which the sample does not hold`);
  const byCase = latestAnswers(answers, (a) => a.case);
  const decided: JudgedCase[] = [];
  const answered: JudgedCase[] = [];
  const judges = new Set<string>();
  let open = 0;
  let single = 0;
  for (const c of cases) {
    const rows = byCase.get(c.case);
    for (const judge of rows?.keys() ?? []) judges.add(judge);
    const settled = settle(rows && new Map([...rows].map(([judge, row]) => [judge, row.answer])));
    if (settled.kind === "open") open++;
    else if (settled.kind === "single") {
      single++;
      answered.push({ stratum: c.stratum, system: c.system, judges: [settled.answer, settled.answer] });
    } else {
      const judged = { stratum: c.stratum, system: c.system, judges: settled.judges };
      decided.push(judged);
      answered.push(judged);
    }
  }
  const provisional = (): YesNoReading["provisional"] => {
    const { verdict: _never, ...rest } = measure(answered, populations, target);
    return rest;
  };
  return {
    cases: cases.length,
    judges: [...judges].sort(),
    open,
    single,
    decided: decided.length ? measure(decided, populations, target) : null,
    provisional: single ? provisional() : null,
  };
}

export interface PartitionReading {
  items: number;
  judges: string[];
  /** Fewer than two judges labelled the set: a reading, never a verdict. */
  provisional: boolean;
  /** Real events, counting as one only what every judge calls one (the meet of their partitions). */
  events: number;
  /** Real events if every "same event" of any judge held (the join): below `events` by the links the judges disagree on. */
  eventsAtLeast: number;
  /** Rows the examined grouping shows for these items. */
  rows: number;
  /**
   * G1, split apart. `missed` of `chances`: an event of n cards needs n - 1 joins, and each further row it is spread
   * over is one missed. `events` of `multi`: events of two cards or more that are not on one row; `rate` is the
   * Wilson interval of that share (an event is the unit closest to independent; joins inside one event are not).
   */
  split: { missed: number; chances: number; events: number; multi: number; rate: Interval; worst: Array<{ items: string[]; rows: number }> };
  /**
   * G2, merged wrongly. `wrong` of `chances`: a row of n cards made n - 1 joins, and each further event no judge
   * ties to the others is one wrong. `groups` of `multi`: rows of two cards or more that mix such events.
   */
  merged: { wrong: number; chances: number; groups: number; multi: number; rate: Interval; worst: Array<{ items: string[]; events: number }> };
}

const blocks = (items: readonly string[], key: (item: string) => string) => {
  const out = new Map<string, string[]>();
  for (const item of items) out.set(key(item), [...(out.get(key(item)) ?? []), item]);
  return [...out.values()];
};

/** The join of the judges' partitions: items any judge ties together, transitively, share a root. */
function joinRoots(items: readonly string[], labels: ReadonlyArray<ReadonlyMap<string, string>>): Map<string, string> {
  const parent = new Map(items.map((item) => [item, item]));
  const find = (item: string): string => {
    let root = item;
    while (parent.get(root) !== root) root = parent.get(root)!;
    for (let at = item; at !== root; ) {
      const next = parent.get(at)!;
      parent.set(at, root);
      at = next;
    }
    return root;
  };
  for (const judge of labels)
    for (const block of blocks(items, (item) => judge.get(item)!)) for (const item of block.slice(1)) parent.set(find(item), find(block[0]!));
  return new Map(items.map((item) => [item, find(item)]));
}

/**
 * Holds one grouping of `items` against the judges' event labels. A split is charged only where every judge says
 * "same event" (the meet), a wrong merge only where no judge ties the cards together, even through other cards
 * (the join); what lies between is the judges' disagreement and is charged to nobody. An item the examined grouping
 * leaves without a group stands alone. Every judge must have labelled every item.
 */
export function readPartition(
  items: readonly string[],
  labels: ReadonlyMap<string, ReadonlyMap<string, string>>,
  examined: ReadonlyMap<string, string | null | undefined>,
): PartitionReading {
  if (new Set(items).size !== items.length) throw new RangeError("an item appears twice in the set");
  if (!labels.size) throw new RangeError("nobody has labelled this set");
  const known = new Set(items);
  for (const [judge, byItem] of labels) {
    const missing = items.filter((item) => !byItem.get(item));
    if (missing.length) throw new RangeError(`${judge} left ${missing.length} item(s) unlabelled: ${missing.slice(0, 3).join(", ")}`);
    const stray = [...byItem.keys()].find((item) => !known.has(item));
    if (stray) throw new RangeError(`${judge} labelled ${stray}, which the set does not hold`);
  }
  const judged = [...labels.values()];
  const meet = blocks(items, (item) => JSON.stringify(judged.map((byItem) => byItem.get(item))));
  const root = joinRoots(items, judged);
  const row = (item: string) => examined.get(item) ?? `\u0000alone:${item}`;
  const rows = blocks(items, row);
  const count = <T>(of: readonly string[], key: (item: string) => T) => new Set(of.map(key)).size;

  const splitEvents = meet.map((event) => ({ items: event, rows: count(event, row) })).filter((event) => event.rows > 1);
  const multiEvents = meet.filter((event) => event.length > 1).length;
  const mixedRows = rows.map((group) => ({ items: group, events: count(group, (item) => root.get(item)) })).filter((group) => group.events > 1);
  const multiRows = rows.filter((group) => group.length > 1).length;
  return {
    items: items.length,
    judges: [...labels.keys()].sort(),
    provisional: labels.size < 2,
    events: meet.length,
    eventsAtLeast: new Set(root.values()).size,
    rows: rows.length,
    split: {
      missed: splitEvents.reduce((sum, event) => sum + event.rows - 1, 0),
      chances: items.length - meet.length,
      events: splitEvents.length,
      multi: multiEvents,
      rate: wilson(splitEvents.length, multiEvents),
      worst: splitEvents.sort((a, b) => b.rows - a.rows || b.items.length - a.items.length),
    },
    merged: {
      wrong: mixedRows.reduce((sum, group) => sum + group.events - 1, 0),
      chances: items.length - rows.length,
      groups: mixedRows.length,
      multi: multiRows,
      rate: wilson(mixedRows.length, multiRows),
      worst: mixedRows.sort((a, b) => b.events - a.events || b.items.length - a.items.length),
    },
  };
}

/** What the answers to one question with a standard answer amount to. */
export type SettledFact = { kind: "decided"; answer: string } | { kind: "either" } | { kind: "single"; judge: string; answer: string } | { kind: "open" };

/**
 * The Owner's answer stands alone; two judges decide by agreeing. Two who differ leave the question "either": there is
 * no standard answer to hold anybody to until one of them corrects theirs or the Owner answers.
 */
export function settleFact(answers: ReadonlyMap<string, string> | undefined): SettledFact {
  if (!answers?.size) return { kind: "open" };
  const owner = answers.get(OWNER);
  if (owner !== undefined) return { kind: "decided", answer: owner };
  const [first, ...rest] = [...answers];
  if (!rest.length) return { kind: "single", judge: first![0], answer: first![1] };
  return rest.every(([, answer]) => answer === first![1]) ? { kind: "decided", answer: first![1] } : { kind: "either" };
}

/** Questions read one way or the other; the wrong and the untold ones by name, so each can be looked up. */
export interface FactCount {
  right: number;
  wrong: string[];
  untold: string[];
}

export interface FactReading {
  items: number;
  /** Everyone who answered at least one question. */
  judges: string[];
  /** Questions nobody has answered, one judge has, and two judges answered differently. */
  open: number;
  single: number;
  either: number;
  /** The questions two judges or the Owner settled. Null when there is none. */
  decided: Record<"critical" | "other", FactCount> | null;
  /** With the single-judge questions read as if that judge were right; present only while there are any. */
  provisional: Record<"critical" | "other", FactCount> | null;
}

/**
 * Holds one set of answers against the judges'. `examined` gives the answer the system told a reader for each question;
 * null, or a question it leaves out, means it told nothing, which is neither right nor wrong.
 */
export function readFacts(
  items: ReadonlyArray<{ item: string; critical: boolean }>,
  labels: ReadonlyArray<{ item: string; judge: string; answer: string }>,
  examined: ReadonlyMap<string, string | null>,
): FactReading {
  const known = new Set(items.map((row) => row.item));
  if (known.size !== items.length) throw new RangeError("a question appears twice in the set");
  const stray = labels.find((row) => !known.has(row.item));
  if (stray) throw new RangeError(`${stray.judge} answered ${stray.item}, which the set does not hold`);
  const byItem = latestAnswers(labels, (row) => row.item);
  const blank = () =>
    ({ critical: { right: 0, wrong: [], untold: [] }, other: { right: 0, wrong: [], untold: [] } }) as Record<"critical" | "other", FactCount>;
  const decided = blank();
  const answered = blank();
  const judges = new Set<string>();
  const seen = { decided: 0, single: 0, either: 0, open: 0 };
  for (const { item, critical } of items) {
    const rows = byItem.get(item);
    for (const judge of rows?.keys() ?? []) judges.add(judge);
    const settled = settleFact(rows && new Map([...rows].map(([judge, row]) => [judge, row.answer])));
    seen[settled.kind]++;
    if (settled.kind === "open" || settled.kind === "either") continue;
    const told = examined.get(item) ?? null;
    for (const count of settled.kind === "decided" ? [decided, answered] : [answered]) {
      const group = count[critical ? "critical" : "other"];
      if (told === null) group.untold.push(item);
      else if (told === settled.answer) group.right++;
      else group.wrong.push(item);
    }
  }
  return {
    items: items.length,
    judges: [...judges].sort(),
    open: seen.open,
    single: seen.single,
    either: seen.either,
    decided: seen.decided ? decided : null,
    provisional: seen.single ? answered : null,
  };
}
