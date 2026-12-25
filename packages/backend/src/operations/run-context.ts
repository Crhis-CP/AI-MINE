import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "../db.ts";

/** Identity returned by recordRun; never infer this from status, timing or a job name alone. */
export const recordedRunContext = new AsyncLocalStorage<{ id: string; job: string }>();

/** Worker recovery reads only the last completed result; running/failed attempts never advance it. */
export async function latestSuccessfulRunResult(job: string): Promise<unknown> {
  const [row] = await sql<{ detail: unknown }[]>`SELECT detail FROM job_runs
    WHERE job=${job} AND status='ok' ORDER BY started_at DESC,id DESC LIMIT 1`;
  return row?.detail ?? null;
}

/** Preserve the newest failure/unfinished observation, excluding only the exact invoking run. */
export async function previousRecordedRun(job: string) {
  const current = recordedRunContext.getStore();
  const [row] = await sql<{ id: string; started_at: Date; finished_at: Date | null; status: string; detail: unknown }[]>`
    SELECT id::text,started_at,finished_at,status,detail FROM job_runs
    WHERE job=${job} AND id IS DISTINCT FROM ${current?.job === job ? current.id : null}::bigint
    ORDER BY started_at DESC,job_runs.id DESC LIMIT 1`;
  return row ?? null;
}
