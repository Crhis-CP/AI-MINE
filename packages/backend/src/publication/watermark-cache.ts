import type { Db } from "../db.ts";

/**
 * Reads computed from the whole news scope, shared between requests while nothing they depend on can have changed.
 *
 * A value is reused only for a request whose time falls inside the value's validity: from the instant it was computed
 * for, until the earliest of `ttlMs` later, the next held pick's release, and the value's own `validUntil`; and only while
 * the news read watermark (bumped in the same transaction as any publication, report-group, source permission or
 * withdrawal change) is the one it was computed under. Identical requests arriving together share one computation under
 * the same rule: a request that arrives after that computation's validity ends computes its own.
 *
 * Kept warm (TASK-0799): once `warm` has started, a value read in the last `windowMs` is computed again in the background
 * shortly before its validity ends or as soon as the watermark moves, under exactly the same rule, so the next request
 * finds it ready instead of paying for the computation. No value is ever used outside its validity.
 */
export interface WatermarkComputed<T> {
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
export type ReadWatermark = (now: Date, db: Db) => Promise<{ version: string; releaseAt: number }>;

/** How values are kept warm: see `watermarkCache(...).warm`. */
export interface Warming {
  /** Keep a key warm while it was read within this long (ms). */
  windowMs: number;
  /** At most this many keys, the most recently read. */
  maxKeys: number;
  /** Compute again once a value has at most this long (ms) left. */
  leadMs: number;
  /** How often to look (ms). */
  intervalMs: number;
  /** Runs one look's reads, e.g. in one custom-plan transaction. */
  run: <R>(fn: (db: Db) => Promise<R>) => Promise<R>;
}

export function watermarkCache<T>({ watermark, ttlMs, maxEntries, maxRows }: { watermark: ReadWatermark; ttlMs: number; maxEntries: number; maxRows: number }) {
  const entries = new Map<string, Entry<T>>();
  const pending = new Map<string, Promise<Entry<T>>>();
  // Keys read recently, oldest first, with how to compute each one again for another instant.
  const recent = new Map<string, { readAt: number; recompute: (now: Date, db: Db) => Promise<WatermarkComputed<T>> }>();
  let warming: Warming | null = null;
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
  // One computation for `key` under `version`, valid from `at`; requests and warming arriving meanwhile share it.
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
  const remember = (key: string, at: number, recompute: ((now: Date, db: Db) => Promise<WatermarkComputed<T>>) | undefined) => {
    if (!warming || !recompute) return;
    recent.delete(key);
    recent.set(key, { readAt: at, recompute });
    for (const [oldest] of recent) {
      if (recent.size <= warming.maxKeys) break;
      recent.delete(oldest);
    }
  };
  let looking = false;
  const look = async (settings: Warming) => {
    if (looking) return;
    looking = true;
    try {
      const now = new Date(),
        at = now.getTime();
      for (const [key, { readAt }] of recent) if (at - readAt > settings.windowMs) recent.delete(key);
      if (!recent.size) return;
      await settings.run(async (db) => {
        const { version, releaseAt } = await watermark(now, db);
        for (const [key, { recompute }] of recent) {
          const entry = entries.get(key);
          if (entry && holds(entry, version, at) && entry.until - at > settings.leadMs) continue;
          if (pending.has(`${key}:${version}`)) continue;
          await start(key, at, version, releaseAt, () => recompute(now, db)).catch(() => {});
        }
      });
    } catch {
      // A failed look leaves requests to compute for themselves, as without warming.
    } finally {
      looking = false;
    }
  };
  return {
    /**
     * The value for `key` at `now`. `recompute`, when given, computes the same value for another instant; warming uses it
     * to keep a recently read key ready.
     */
    async read(
      key: string,
      now: Date,
      db: Db,
      compute: () => Promise<WatermarkComputed<T>>,
      recompute?: (now: Date, db: Db) => Promise<WatermarkComputed<T>>,
    ): Promise<T> {
      const { version, releaseAt } = await watermark(now, db);
      const at = now.getTime();
      remember(key, at, recompute);
      const hit = entries.get(key);
      if (hit && holds(hit, version, at)) return hit.value;
      const joined = pending.get(`${key}:${version}`);
      if (joined) {
        // A shared computation that fails (e.g. a background one) leaves this request to compute for itself.
        const shared = await joined.catch(() => null);
        return shared && holds(shared, version, at) ? shared.value : (await compute()).value;
      }
      return (await start(key, at, version, releaseAt, compute)).value;
    },
    /** Start keeping recently read keys warm; returns the function that stops it. */
    warm(settings: Warming): () => void {
      warming = settings;
      const timer = setInterval(() => void look(settings), settings.intervalMs);
      timer.unref();
      return () => {
        clearInterval(timer);
        if (warming === settings) warming = null;
        recent.clear();
      };
    },
    /** Tests: forget every computed value. */
    clear() {
      entries.clear();
      pending.clear();
      recent.clear();
      cachedRows = 0;
    },
  };
}
