/**
 * One document interpreted (TASK-1064): every part of it asked about once, every statement held against the original by
 * code (check.ts) and then judged by a second reading, and at the end a headline made of what stood up. Pure but for
 * `ask`, which has the model asked and remembers the answers: the same answers always give the same interpretation.
 */
import { type Amount, amountsIn, unfounded } from "../../core/amounts.ts";
import { sharedNumbers } from "../../core/shared-numbers.ts";
import { clip } from "../../core/lifecycle.ts";
import { checkReply, type Dropped, wordsOf } from "./check.ts";
import { countedInFacts, countedOtherwise } from "./counted-from.ts";
import { saidOfOthers, type Target, targetsInTitle } from "./done-to-others.ts";
import { cited, evidenceBook, type Interpretation, type Item, saysOf } from "./items.ts";
import { asOne, rowsIn } from "./numbered-rows.ts";
import { itselfIn, saidOfItself } from "./own-days.ts";
import { type HeadlineReply, readHeadline, readReply, readVerdicts, type Reply, UnusableReply, type Verdict } from "./reply.ts";
import { openSource, type SourcePart } from "./source.ts";
import { givenToAnother } from "./whose-number.ts";

/** One question to a model: its whole input, and how the answer is read. An answer nobody can use throws UnusableReply. */
export type Question<T> = {
  purpose: "policy_interpret" | "policy_verify";
  prompt: "policy-interpret" | "policy-verify";
  body: Record<string, unknown>;
  parts: readonly SourcePart[];
  read: (value: unknown) => T;
};
export type Ask = <T>(question: Question<T>) => Promise<T>;

export type Provision = { label: string | null; parts: readonly SourcePart[] };
export type DocumentInput = {
  /** What the document is, as its page prints it; the model repeats none of it. */
  document: { title: string; number: string | null; jurisdiction: string; authority: string | null; document_type: string | null; language: string };
  /** What the program has read from it already, a fact a line. */
  known: readonly string[];
  /** The words of the text from which it has read when it begins and ends to apply. */
  force: readonly string[];
  /** Among what is known, which other documents it changes or repeals. */
  targets: readonly Target[];
  /** Whether it changes or ends other documents. */
  amends: boolean;
  parts: readonly SourcePart[];
  /** What is to be asked about, call by call. */
  chunks: readonly (readonly Provision[])[];
};
type Headline = Pick<Interpretation, "headline_zh" | "summary_zh">;
export type InterpretationResult = {
  status: "verified" | "excluded" | "uncertain" | "failed";
  interpretation: Interpretation;
  dropped: Dropped[];
  calls: { interpret: number; verify: number };
};

const CLAIMS_PER_CALL = 24,
  /** Bytes of what is already told that go along with the next part. */
  TOLD_BYTES = 3_000,
  FACT_BYTES = 24_000,
  HEADLINE = 40,
  SUMMARY = 200;
const IRRELEVANT = "irrelevant";
/** As many lines as fit. */
const within = (lines: readonly string[], bytes: number): string[] => {
  let left = bytes;
  return lines.filter((line) => {
    left -= Buffer.byteLength(line);
    return left >= 0;
  });
};

/** Every fact on a line with its number; where there are very many, each is cut rather than the last ones left out. */
function listed(facts: readonly Item[]): string[] {
  for (const length of [300, 120, 80, 50]) {
    const lines = facts.map(({ id, says }) => `${id} ${clip(says, length)}`);
    if (length === 50 || Buffer.byteLength(lines.join("")) <= FACT_BYTES) return within(lines, FACT_BYTES);
  }
  return [];
}

export async function interpretDocument(input: DocumentInput, ask: Ask): Promise<InterpretationResult> {
  const { document } = input;
  const spanish = /^es\b/iu.test(document.language),
    chinese = /^zh\b/iu.test(document.language);
  const itself = itselfIn(input.known, document.title, input.force);
  const numbers: Amount[] = [
    ...openSource(input.parts, { spanish }).amounts(),
    ...[document.title, document.number ?? ""].flatMap((text) => amountsIn(text, { spanish })),
  ];
  const shared = sharedNumbers(input.parts.map(({ text }) => text).join("\n"), document.authority);
  const calls = { interpret: 0, verify: 0 },
    dropped: Dropped[] = [],
    unread: string[] = [],
    relevance: Reply["relevance"][] = [];
  const book = evidenceBook();
  let items: Item[] = [];

  /** Asks, and once more with the reason when nothing can be made of the answer; null when that is no better. */
  const twice = async <T>(make: (again: string | null) => Question<T>): Promise<T | null> => {
    let reason: string | null = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const question = make(reason);
      calls[question.purpose === "policy_verify" ? "verify" : "interpret"]++;
      try {
        return await ask(question);
      } catch (error) {
        if (!(error instanceof UnusableReply)) throw error;
        reason = error.message;
      }
    }
    return null;
  };
  /** What a second reading of the same words makes of each statement; one it does not speak about is asked about once more. */
  const judge = async (claims: readonly { id: string; says: string }[], against: Record<string, unknown>, parts: readonly SourcePart[], phase: string) => {
    const verdicts = new Map<string, Verdict>();
    for (let from = 0; from < claims.length; from += CLAIMS_PER_CALL) {
      let open = claims.slice(from, from + CLAIMS_PER_CALL);
      for (let attempt = 1; attempt <= 2 && open.length; attempt++) {
        const asked = open.map(({ id }) => id);
        calls.verify++;
        try {
          const answers = await ask({
            purpose: "policy_verify",
            prompt: "policy-verify",
            body: {
              phase,
              document,
              ...against,
              claims: open.map(({ id, says }) => ({ id, says })),
              ...(attempt > 1 ? { again: "上次的回复不能用或漏了这几条" } : {}),
            },
            parts,
            read: (value) => readVerdicts(value, asked),
          });
          for (const answer of answers) verdicts.set(answer.id, answer);
        } catch (error) {
          if (!(error instanceof UnusableReply)) throw error;
        }
        open = open.filter(({ id }) => !verdicts.has(id));
      }
    }
    return verdicts;
  };
  const upheld = <T extends { id: string; says: string }>(claims: readonly T[], verdicts: ReadonlyMap<string, Verdict>): T[] =>
    claims.filter(({ id, says }) => {
      const answer = verdicts.get(id);
      if (answer?.verdict === "supports") return true;
      dropped.push({
        item: says.slice(0, 300),
        reason: answer ? `核对没有通过（${VERDICT_ZH[answer.verdict]}）：${answer.text_says ?? "没有说明"}` : "没有得到核对结果",
      });
      return false;
    });

  for (const [index, chunk] of input.chunks.entries()) {
    const parts = chunk.flatMap((provision) => provision.parts),
      source = openSource(parts, { spanish });
    const original = { provisions: chunk.map(({ label, parts }) => ({ label, parts: parts.map(({ ref, text }) => ({ ref, text })) })) };
    const wantsTitle = !chinese && !items.some(({ kind }) => kind === "title");
    const reply = await twice((again) => ({
      purpose: "policy_interpret",
      prompt: "policy-interpret",
      body: {
        phase: "interpret",
        document,
        known: input.known,
        chunk: { index: index + 1, count: input.chunks.length },
        already_told: within(items.map(({ says }) => says).reverse(), TOLD_BYTES).reverse(),
        title_wanted: wantsTitle,
        ...original,
        ...(again ? { again: `上次的回复不能用：${again}。这次写短一些，只写最重要的。` } : {}),
      },
      parts,
      read: readReply,
    }));
    if (!reply) {
      const [first, last] = [chunk[0]?.label, chunk.at(-1)?.label];
      unread.push(first && last && first !== last ? `${first}到${last}` : (first ?? `第 ${index + 1} 段`));
      continue;
    }
    relevance.push(reply.relevance);
    const { targets, amends } = input;
    const checked = checkReply(reply, {
      source,
      book,
      title: document.title,
      itself,
      targets,
      shared,
      document: numbers,
      amends,
      prefix: `c${index + 1}i`,
      told: new Set(items.map(({ says }) => wordsOf(says))),
    });
    dropped.push(...checked.dropped);
    const title = wantsTitle
      ? titleOf(reply.title_zh, numbers, (text) => saidOfOthers(text, [...targets, ...targetsInTitle(document.title)], shared), index + 1)
      : null;
    if (typeof title === "string") dropped.push({ item: reply.title_zh!.slice(0, 300), reason: title });
    const claims = [...(title && typeof title !== "string" ? [title] : []), ...checked.items];
    if (claims.length) items = [...items, ...upheld(claims, await judge(claims, { known: input.known, ...original }, parts, "verify"))];
    else if (reply.relevance === "excluded") {
      const verdicts = await judge(
        [{ id: IRRELEVANT, says: "这一段规定的事，和矿业公司办矿没有直接关系" }],
        { known: input.known, ...original },
        parts,
        "verify",
      );
      if (verdicts.get(IRRELEVANT)?.verdict !== "supports") relevance.push("uncertain");
    }
  }

  const facts = items.filter(({ kind }) => kind !== "title");
  const refused = dropped.length;
  const done = (status: InterpretationResult["status"], headline: Headline, ordered = items): InterpretationResult => ({
    status,
    interpretation: {
      relevance: status === "verified" ? "relevant" : status === "excluded" ? "excluded" : "uncertain",
      ...headline,
      items: ordered,
      evidence: cited(ordered, book.evidence),
      unread,
      refused,
    },
    dropped,
    calls,
  });
  const nothing = { headline_zh: null, summary_zh: null };
  if (!facts.some(({ kind }) => kind === "rule" || kind === "duty" || kind === "point" || kind === "project")) {
    if (relevance.length && !unread.length && relevance.every((value) => value === "excluded")) return done("excluded", nothing);
    return done(relevance.length && !relevance.includes("relevant") ? "uncertain" : "failed", nothing);
  }

  // The headline and the summary say nothing that is not among the facts, and are held against them like these against the original.
  const lines = listed(facts);
  const headline = await twice<HeadlineReply>((again) => ({
    purpose: "policy_interpret",
    prompt: "policy-interpret",
    body: { phase: "headline", document, known: input.known, facts: lines, ...(again ? { again: `上次的回复不能用：${again}。` } : {}) },
    parts: [],
    read: readHeadline,
  }));
  const said = facts.map((fact) => fact.says),
    stated = [...said.flatMap((says) => amountsIn(says, { counted: true })), ...numbers.filter(({ unit }) => unit === "ref")],
    rows = facts.flatMap(({ kind, says }) => rowsIn(asOne(says, kind === "duty")));
  /** What a line above the facts says that neither these nor the program's own reading have. */
  const beyond = (says: string, as: "headline" | "summary"): string | null => {
    const own = saidOfItself(says, itself, as);
    if (own.wrong) return `“${own.wrong}”：和程序从原文读出的施行日、有效期对不上`;
    const effect = saidOfOthers(says, input.targets, shared);
    if (effect) return `“${effect}”：程序没有从原文读出这样的废止或修改`;
    const wrong = unfounded(amountsIn(own.rest, { counted: true }), stated)?.amount;
    if (wrong) return `“${says.slice(wrong.from, wrong.to)}”不在已核对的内容里`;
    const counted = countedOtherwise(own.rest, itself, countedInFacts(said, itself));
    if (counted) return `“${counted}”：已核对的内容里不是这样算的`;
    const mixed = givenToAnother(own.rest, rows);
    return mixed && `“${mixed}”：已核对的内容里，这个数说的是另一件事`;
  };
  const drafts = (["headline_zh", "summary_zh"] as const).flatMap((id) => {
    const says = headline?.[id];
    if (!says) return [];
    const wrong = beyond(says, id === "headline_zh" ? "headline" : "summary"),
      long = says.length > (id === "headline_zh" ? HEADLINE : SUMMARY);
    if (wrong || long) dropped.push({ item: says.slice(0, 300), reason: wrong ?? "太长" });
    return wrong || long ? [] : [{ id, says }];
  });
  const kept = drafts.length ? upheld(drafts, await judge(drafts, { known: input.known, facts: lines }, [], "verify_headline")) : [];
  const text = (id: "headline_zh" | "summary_zh") => kept.find((draft) => draft.id === id)?.says ?? null;
  const rank = new Map((headline?.first ?? []).map((id, at) => [id, at]));
  const weightiest = items
    .map((item, at) => ({ item, at }))
    .sort((a, b) => (rank.get(a.item.id) ?? 1e6) - (rank.get(b.item.id) ?? 1e6) || a.at - b.at)
    .map(({ item }) => item);
  return done("verified", { headline_zh: text("headline_zh"), summary_zh: text("summary_zh") }, weightiest);
}
const VERDICT_ZH: Record<Verdict["verdict"], string> = {
  supports: "支持",
  limits: "原文另有条件或范围",
  contradicts: "和原文相反",
  not_found: "原文没有这样说",
};

/** The title in Chinese, as a statement about the original one, or why it is none: a number in it must be the document's, and what it does to others as the program has read it. */
function titleOf(title: string | null, numbers: readonly Amount[], beyond: (title: string) => string | null, chunk: number): Item | string | null {
  if (!title) return null;
  if (title.length > 250) return "太长";
  if (!/\p{Script=Han}/u.test(title)) return "没有用中文写";
  const wrong = unfounded(amountsIn(title, { counted: true }), numbers)?.amount;
  if (wrong) return `“${title.slice(wrong.from, wrong.to)}”在原文里没有`;
  const effect = beyond(title);
  if (effect) return `“${effect}”：程序没有从原文读出这样的废止或修改`;
  const told = { kind: "title" as const, text: title };
  return { ...told, id: `c${chunk}t`, says: saysOf(told), evidence_ids: [] };
}
