// Process heartbeats for the runs view and the watchdog: one settings row per process role.
import { hostname } from "node:os";
import { sql } from "../db.ts";

const startedAt = new Date().toISOString();

export async function beat(role: string, detail: Record<string, unknown> = {}) {
  const value = { ...detail, pid: process.pid, host: hostname(), release: process.env.AMP_RELEASE ?? "dev", startedAt, at: new Date().toISOString() };
  await sql`INSERT INTO settings (key, value, updated_by) VALUES (${`heartbeat.${role}`}, ${sql.json(value)}, ${role})
            ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`;
}

/** Beats now and every minute until the process exits. */
export function startHeartbeat(role: string): NodeJS.Timeout {
  void beat(role).catch(() => {});
  const timer = setInterval(() => void beat(role).catch(() => {}), 60_000);
  timer.unref();
  return timer;
}

/** A process that has not beaten for this long is taken to be down (the runs view uses the same three minutes). */
export const STALE_HEARTBEAT_MS = 3 * 60_000;

/** Each process role's last beat, for the admin overview (TASK-0775): read-only, one settings row per role. */
export async function processHeartbeats(now = Date.now()): Promise<Array<{ role: string; alive: boolean; at: Date; release: string | null }>> {
  const rows = await sql<{ key: string; value: Record<string, unknown>; updated_at: Date }[]>`
    SELECT key, value, updated_at FROM settings WHERE key LIKE 'heartbeat.%' ORDER BY key`;
  return rows.map((row) => ({
    role: row.key.slice("heartbeat.".length),
    alive: now - row.updated_at.getTime() < STALE_HEARTBEAT_MS,
    at: row.updated_at,
    release: typeof row.value.release === "string" ? row.value.release : null,
  }));
}
