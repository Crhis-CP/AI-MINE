// How far an event has come since the reader's place in it (TASK-1043). Apart from the store (tracking.ts), which every page
// loads: only the event page, the tracking page and the check behind the number need it.
import type { Mark } from "./tracking.ts";

/** What a step is told by: its name, and when it was first reported. */
interface Step {
  fact_id: string;
  first_report_at: string;
}

export interface Progress<S extends Step> {
  /** The steps it has taken since, newest first. */
  steps: S[];
  /** It has taken more than the answer lists. */
  more: boolean;
  /** The step it stood at then; null where that is not known. */
  before: S | null;
}

/**
 * What an event has done since the reader's place in it; `developments` are its steps, newest first, or the newest of
 * them, with their number and the first of all beside. A step told again by later reports is no new step.
 */
export function progressSince<S extends Step>(
  { developments, development_count, first_development }: { developments: readonly S[]; development_count: number; first_development: S | null },
  mark: Mark,
): Progress<S> {
  const seen = mark.step ? developments.findIndex((step) => step.fact_id === mark.step) : -1;
  if (seen >= 0) return { steps: developments.slice(0, seen), more: false, before: developments[seen]! };
  // Saved before places were kept, or so far behind that its step is not in the answer: told apart by time.
  const isNew = (step: S) => Date.parse(step.first_report_at) > Date.parse(mark.at);
  const known = developments.findIndex((step) => !isNew(step));
  if (known >= 0) return { steps: developments.slice(0, known), more: false, before: developments[known]! };
  const more = development_count > developments.length;
  return { steps: [...developments], more, before: more && first_development && !isNew(first_development) ? first_development : null };
}
