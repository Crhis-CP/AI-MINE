// Completed queue jobs are kept two days (TASK-0772). Kept apart from queue.ts so its SQL fingerprints stay as they are.
import { sql } from "../db.ts";

/**
 * pg-boss keeps every finished job seven days. Completed ones are removed here after two: the runs view reads job_runs
 * (30 days, failures 90) and the admin and alert counts read the last day. Failed and cancelled jobs, queue settings
 * and each job's own deletion_seconds are left to pg-boss. Never removed here: the event shadow's completed jobs (nothing
 * adds to them any more; whether they go is the Owner's call), completed parents whose dependants pg-boss has not released yet
 * (`blocking`), and jobs whose singleton slot is recent (the longest singletonSeconds in use is an hour).
 *
 * Runs hourly (worker schedule ops.queue-retention). About 300,000 ordinary jobs complete a day; the table has no index
 * on completed_on, so a run reads it once: one bounded scan picks up to 200,000 candidates (name, id, completed_on),
 * and they are deleted in batches of 5,000 by primary key, each batch a short transaction that checks every condition
 * again. Two runs never delete at once (an advisory lock taken in each batch; the one that waits stops). Every
 * statement has a 250 ms lock timeout and a 2 s statement timeout: a scan or batch that hits either stops the run
 * (busy or timeout) instead of holding the job, and the next hour tries again. A run also stops after five minutes,
 * and pauses briefly between batches. The row cap is not a WAL cap: the WAL actually written is checked after release.
 */
export const COMPLETED_JOB_DAYS = 2;
export const KEEP_COMPLETED_QUEUES: readonly string[] = ["news.events.shadow"];
export interface PruneLimits {
  batch: number;
  batches: number;
  /** Wall time for one run. */
  budgetMs: number;
  pauseMs: number;
  /** Milliseconds now; tests give a fixed clock. */
  clock: () => number;
}
export const PRUNE_LIMITS: Readonly<PruneLimits> = { batch: 5000, batches: 40, budgetMs: 5 * 60_000, pauseMs: 200, clock: Date.now };

/**
 * done: every eligible row found was handled; limit: the run's candidate cap was reached, more may be left; time: the
 * run's five minutes ran out; busy: a lock was not granted in 250 ms (the night compaction); locked: another run is
 * deleting; timeout: a statement ran past 2 s.
 */
export type PruneStop = "done" | "limit" | "time" | "busy" | "locked" | "timeout";
export interface PruneResult {
  candidates: number;
  deleted: number;
  batches: number;
  stoppedBy: PruneStop;
  /** Eligible rows left and the oldest completion among them; null when they could not be read in time. */
  remaining: number | null;
  oldestCompletedOn: string | null;
  /** Why the remaining count is unknown when reading it failed for a reason other than a timeout. */
  remainingError?: string;
}

const LOCK_NOT_AVAILABLE = "55P03";
const QUERY_CANCELED = "57014";
const stopFor = (error: unknown, step: "lock" | "other"): PruneStop | null => {
  const code = (error as { code?: string }).code;
  if (code === LOCK_NOT_AVAILABLE) return step === "lock" ? "locked" : "busy";
  if (code === QUERY_CANCELED) return "timeout";
  return null;
};

const eligible = (cutoff: Date) => sql`
  o.state = 'completed' AND o.completed_on < ${cutoff} AND o.name <> ALL(${[...KEEP_COMPLETED_QUEUES]}::text[]) AND NOT o.blocking
  AND (o.singleton_on IS NULL OR o.singleton_on < ${cutoff}::timestamptz AT TIME ZONE 'UTC')`;

type Candidate = { name: string; id: string; completed_on: Date };

export async function pruneCompletedJobs(now = new Date(), opts: Partial<PruneLimits> = {}): Promise<PruneResult> {
  const limits = { ...PRUNE_LIMITS, ...opts };
  const cap = limits.batch * limits.batches;
  const cutoff = new Date(now.getTime() - COMPLETED_JOB_DAYS * 86400_000);
  const started = limits.clock();
  const timeLeft = () => limits.clock() - started < limits.budgetMs;
  const result: PruneResult = { candidates: 0, deleted: 0, batches: 0, stoppedBy: "done", remaining: null, oldestCompletedOn: null };

  let candidates: Candidate[];
  try {
    candidates = await sql.begin(async (tx) => {
      await tx`SET LOCAL lock_timeout = '250ms'`;
      await tx`SET LOCAL statement_timeout = '2s'`;
      return tx<Candidate[]>`SELECT o.name, o.id::text AS id, o.completed_on FROM pgboss.job o WHERE ${eligible(cutoff)} LIMIT ${cap}`;
    });
  } catch (error) {
    const stop = stopFor(error, "other");
    if (!stop) throw error;
    return { ...result, stoppedBy: stop };
  }
  result.candidates = candidates.length;
  const complete = candidates.length < cap;

  let next = 0;
  while (next < candidates.length) {
    if (result.batches > 0) await new Promise((resolve) => setTimeout(resolve, limits.pauseMs));
    // No batch starts once the run's time is spent, the first one included.
    if (!timeLeft()) {
      result.stoppedBy = "time";
      break;
    }
    const chunk = candidates.slice(next, next + limits.batch);
    let step: "lock" | "other" = "lock";
    try {
      result.deleted += await sql.begin(async (tx) => {
        await tx`SET LOCAL lock_timeout = '250ms'`;
        await tx`SET LOCAL statement_timeout = '2s'`;
        await tx`SELECT pg_advisory_xact_lock(hashtext('queue-completed-prune'))`;
        step = "other";
        const rows = await tx`DELETE FROM pgboss.job o
          WHERE (o.name, o.id) IN (SELECT c.name, c.id FROM unnest(${chunk.map((c) => c.name)}::text[], ${chunk.map((c) => c.id)}::uuid[]) AS c(name, id))
            AND ${eligible(cutoff)}
          RETURNING 1`;
        return rows.count;
      });
    } catch (error) {
      const stop = stopFor(error, step);
      if (!stop) {
        // The batches already committed stay on the failed run's record (job_runs.error).
        throw new Error(
          `completed job pruning failed after ${result.batches} committed batches, ${result.deleted} rows deleted: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      result.stoppedBy = stop;
      break;
    }
    result.batches += 1;
    next += chunk.length;
  }
  if (result.stoppedBy === "done" && !complete) result.stoppedBy = "limit";

  if (complete) {
    // The scan found every eligible row, so what is left is what this run did not reach.
    const left = candidates.slice(next);
    result.remaining = left.length;
    const oldest = left.reduce<Date | null>((min, c) => (!min || c.completed_on < min ? c.completed_on : min), null);
    result.oldestCompletedOn = oldest ? new Date(oldest).toISOString() : null;
  } else if (result.stoppedBy === "limit" && timeLeft()) {
    // More may be left beyond the cap: one more bounded scan for the record, given up after 2 s. After any other
    // stop the table is busy or the time is spent, so the count is left unknown rather than read again.
    try {
      const [row] = await sql.begin(async (tx) => {
        await tx`SET LOCAL lock_timeout = '250ms'`;
        await tx`SET LOCAL statement_timeout = '2s'`;
        return tx<{ n: string; oldest: Date | null }[]>`SELECT count(*)::text AS n, min(o.completed_on) AS oldest FROM pgboss.job o WHERE ${eligible(cutoff)}`;
      });
      result.remaining = Number(row!.n);
      result.oldestCompletedOn = row!.oldest ? new Date(row!.oldest).toISOString() : null;
    } catch (error) {
      // The deletes are committed; a failed count only leaves the rest unknown, said so on the run's record.
      if (!stopFor(error, "other")) result.remainingError = (error instanceof Error ? error.message : String(error)).slice(0, 300);
    }
  }
  return result;
}
