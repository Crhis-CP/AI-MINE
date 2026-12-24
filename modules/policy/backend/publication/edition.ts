/**
 * What readers get of one revision (TASK-1064): the basic edition with what the program read from the text and what the
 * 初筛 says of it, and the complete one where there is a verified interpretation. Publication and the policy exam both
 * make their pages here, so the exam cannot judge another page than the one that goes out.
 */
import type { Policy } from "@amp/contracts/http/public";
import type { InstrumentGateResult } from "../core/instrument-gate.ts";
import { type TriageResult, withTriageFacts } from "../core/triage-answer.ts";
import type { Interpretation } from "../pipeline/interpretation/items.ts";
import { type InterpretedInput, interpretedPolicy } from "./interpreted-policy.ts";
import { dateNotes, MOST_QUOTED, quotedFacts, type ReadFacts, readQuotes, unlistedNote, withInstrumentFacts } from "./read-facts.ts";

export type EditionInput = {
  gate: InstrumentGateResult;
  facts: ReadFacts | null;
  /** The answer of the 初筛, where it counts. */
  triage: TriageResult | null;
  /** Whether the document has a Chinese title of its own. */
  chineseTitle: boolean;
  /** Null as long as nothing verified and qualified is there. */
  interpretation: Interpretation | null;
  sourceOf: InterpretedInput["sourceOf"];
  sourceId: string;
  excerptAllowed: boolean;
  today: string;
  /** The public id of a quote, by its name inside this edition. */
  evidenceId: (name: string) => Promise<string>;
};
/** `full` is null, too, when the public record refuses what was put together; the reader keeps the basic facts. */
export async function editionOf(basic: Policy, input: EditionInput): Promise<{ basic: Policy; full: Policy | null }> {
  const { gate, facts, triage, interpretation, sourceId, excerptAllowed, today } = input;
  const all = readQuotes(gate, facts, basic.original_title),
    quotes = all.slice(0, MOST_QUOTED),
    unlisted = all.length > quotes.length ? unlistedNote(all.length - quotes.length) : null,
    quoteIds: string[] = [];
  for (const at of quotes.keys()) quoteIds.push(await input.evidenceId(`rule:${at}`));
  const read = quotedFacts(quotes, quoteIds, basic, sourceId, excerptAllowed);
  const told = withTriageFacts(withInstrumentFacts(basic, { gate, facts, ...read, today, unlisted }), triage, input.chineseTitle);
  if (!interpretation) return { basic: told, full: null };
  const evidenceIds: Record<string, string> = {};
  for (const { id } of interpretation.evidence) evidenceIds[id] = await input.evidenceId(id);
  const full = interpretedPolicy(told, {
    interpretation,
    evidenceIds,
    sourceOf: input.sourceOf,
    sourceId,
    excerptAllowed,
    dateNotes: dateNotes(facts),
    unlisted,
    today,
  });
  return { basic: told, full: full.success ? full.data : null };
}
