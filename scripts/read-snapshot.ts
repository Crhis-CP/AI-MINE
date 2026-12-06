import type { Sql, Tx } from "@amp/backend/db";

/**
 * Runs `read` on one snapshot PostgreSQL refuses to write in: REPEATABLE READ, so every query sees the database as it
 * was at the first one, and READ ONLY, checked inside the transaction before anything is read. Used by the read-only
 * evaluation scripts (accuracy-sample, event-selection-replay), which must never write and never see half a change.
 */
export function readSnapshot<T>(db: Sql, read: (tx: Tx) => Promise<T>): Promise<T> {
  return db.begin("isolation level repeatable read read only", async (tx) => {
    await tx`SET LOCAL statement_timeout = '120s'`;
    await tx`SET LOCAL lock_timeout = '2s'`;
    await tx`SET LOCAL idle_in_transaction_session_timeout = '60s'`;
    const [mode] = await tx<{ read_only: string; isolation: string }[]>`
      SELECT current_setting('transaction_read_only') AS read_only, current_setting('transaction_isolation') AS isolation`;
    if (mode?.read_only !== "on" || mode.isolation !== "repeatable read") throw new Error("read-only snapshot: not a read-only snapshot; nothing read");
    return read(tx);
  }) as Promise<T>;
}
