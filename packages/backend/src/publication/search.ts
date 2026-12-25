// What every search shares: how the words are cut, and how many run at once.
import { withCustomPlans, type Db } from "../db.ts";
import { turns } from "../lib/turns.ts";

export class SearchBusyError extends Error {
  readonly retryAfter: number;
  constructor(retryAfter: number) {
    super("search capacity exhausted");
    this.retryAfter = retryAfter;
  }
}

const searching = turns({
  atOnce: Number(process.env.SEARCH_MAX_CONCURRENCY || 4),
  waiting: Number(process.env.SEARCH_MAX_QUEUE || 8),
  ms: 3000,
  busy: () => new SearchBusyError(5),
});

/** Overflow answers 503 + Retry-After instead of letting machine traffic drag list browsing down. */
export function withSearchCapacity<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  return searching(() => withCustomPlans(fn));
}

/** Search terms: whitespace separated, lower-cased, LIKE metacharacters escaped. */
export function searchTerms(q: string): string[] {
  return (
    q
      .toLowerCase()
      .replace(/(\p{Script=Han})(?=[a-z])/gu, "$1 ")
      // A lone letter before Chinese is one word with it (A股, H股): split off, "a" or "h" would match almost every item.
      .replace(/(?<![a-z0-9])([a-z0-9]*[a-z][a-z0-9]*)(?=\p{Script=Han})/gu, (run) => (run.length > 1 ? `${run} ` : run))
      .split(/\s+/)
      .map((t) => t.trim())
      .filter(Boolean)
      .slice(0, 6)
      .map((t) => t.replace(/[\\%_]/g, (m) => `\\${m}`))
  );
}
