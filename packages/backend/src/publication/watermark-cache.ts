import type { Db } from "../db.ts";

/**
 * Reads computed from the whole news scope, shared between requests while nothing they depend on can have changed.
 *
 * A value is reused only for a request whose time falls inside the value's validity: from the instant it was computed
 * for, until the earliest of `ttlMs` later, the next held pick's release, and the value's own `validUntil`; and only while
 * the news read watermark (bumped in the same transaction as any publication, report-group, source permission or
 * withdrawal change) is the one it was computed under. Identical requests arriving together share one computation under
 * the same rule: a request that arrives after that computation's validity ends computes its own.
 */
interface WatermarkComputed<T> {
  value: T;
  /** Size counted against `maxRows`. */
  rows: number;
  /** The first instant (ms) the value may no longer hold for a reason the watermark does not record. */
  validUntil?: number;
}
interface Entry<T> {
  from: number;
  until: number;
  version: string;
  rows: number;
  value: T;
}

/** The news read watermark and the next held pick's release (ms), as of the request's instant. */
type ReadWatermark = (now: Date, db: Db) => Promise<{ version: string; releaseAt: number }>;

export function watermarkCache<T>({ watermark, ttlMs, maxEntries, maxRows }: { watermark: ReadWatermark; ttlMs: number; maxEntries: number; maxRows: number }) {
  const entries = new Map<string, Entry<T>>();
  const pending = new Map<string, Promise<Entry<T>>>();
  let cachedRows = 0;
  const holds = (entry: Entry<T>, version: string, at: number) => entry.version === version && entry.from <= at && at < entry.until;
  const store = (key: string, entry: Entry<T>) => {
    const previous = entries.get(key);
    if (previous) {
      entries.delete(key);
      cachedRows -= previous.rows;
    }
    // Oldest first: a key read again moves to the end.
    for (const [oldest, old] of entries) {
      if (entries.size < maxEntries && cachedRows + entry.rows <= maxRows) break;
      entries.delete(oldest);
      cachedRows -= old.rows;
    }
    if (entry.rows > maxRows) return;
    entries.set(key, entry);
    cachedRows += entry.rows;
  };
  // One computation for `key` under `version`, valid from `at`; requests arriving meanwhile share it.
  const start = (key: string, at: number, version: string, releaseAt: number, compute: () => Promise<WatermarkComputed<T>>) => {
    const pendingKey = `${key}:${version}`;
    const load = compute().then(({ value, rows, validUntil }) => ({
      from: at,
      until: Math.min(at + ttlMs, releaseAt, validUntil ?? Number.POSITIVE_INFINITY),
      version,
      rows,
      value,
    }));
    pending.set(pendingKey, load);
    return load.then(
      (entry) => {
        pending.delete(pendingKey);
        store(key, entry);
        return entry;
      },
      (error) => {
        pending.delete(pendingKey);
        throw error;
      },
    );
  };
  return {
    async read(key: string, now: Date, db: Db, compute: () => Promise<WatermarkComputed<T>>): Promise<T> {
      const { version, releaseAt } = await watermark(now, db);
      const at = now.getTime();
      const hit = entries.get(key);
      if (hit && holds(hit, version, at)) return hit.value;
      const joined = pending.get(`${key}:${version}`);
      if (joined) {
        // A shared computation that fails leaves this request to compute for itself.
        const shared = await joined.catch(() => null);
        return shared && holds(shared, version, at) ? shared.value : (await compute()).value;
      }
      return (await start(key, at, version, releaseAt, compute)).value;
    },
    /** Tests: forget every computed value. */
    clear() {
      entries.clear();
      pending.clear();
      cachedRows = 0;
    },
  };
}
