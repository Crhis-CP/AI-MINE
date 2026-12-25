// How far an event, a law or a set of rules has come since the reader's place in it (TASK-1043, TASK-1071). Apart from the
// store (tracking.ts), which every page loads: only the pages that show its steps and the check behind the number need it.
import type { Mark, Place } from "./tracking.ts";

/** What a step is told by: its name, and when this site first had it, null for one it had before it kept that time. */
interface Step {
  fact_id: string;
  first_public_at: string | null;
}
/** When this site had a step, as a number to compare: 0 before it kept the time. */
export const hadSince = (step: Step): number => (step.first_public_at ? Date.parse(step.first_public_at) : 0);

/** The place of a reader who has these steps in front of them, newest first: at the first, and knowing of the last to arrive. */
export function placeOf(steps: readonly Step[]): Place {
  const latest = Math.max(0, ...steps.map(hadSince));
  return { ...(steps[0] && { step: steps[0].fact_id }), ...(latest > 0 && { at: new Date(latest).toISOString() }) };
}

export interface Progress<S extends Step> {
  /** The steps that are new to them, newest first. One that came late stands among those they knew, under its own day. */
  steps: S[];
  /** There are more than the answer lists. */
  more: boolean;
  /** The step it stood at then; null where that is not known. */
  before: S | null;
}

/**
 * What is new in an event since the reader's place in it: the steps that have come to stand above theirs, and those this
 * site had only later, which can be of any day (one step in five is reported after a newer one). `developments` are its
 * steps, newest first, or the newest of them, with their number and the first of all beside. A step told again by later
 * reports is no new step.
 */
export function progressSince<S extends Step>(
  { developments, development_count, first_development }: { developments: readonly S[]; development_count: number; first_development: S | null },
  mark: Mark,
): Progress<S> {
  const stood = mark.step ? developments.findIndex((step) => step.fact_id === mark.step) : -1;
  const later = (step: S) => hadSince(step) > Date.parse(mark.at);
  const isNew = (step: S, i: number) => i < stood || (i !== stood && later(step));
  const known = developments.find((step, i) => !isNew(step, i));
  const more = !known && development_count > developments.length;
  return { steps: developments.filter(isNew), more, before: known ?? (more && first_development && !later(first_development) ? first_development : null) };
}
