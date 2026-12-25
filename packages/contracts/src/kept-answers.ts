// A public answer is worked out once and given again while nothing public has changed. The API keeps its answers this way
// and the web server its pages. Before one is given again the version of everything public is read: what was taken down is
// gone with the next request. What the version does not count, such as an event's title, follows within `ms`.

export interface Answer {
  body: Uint8Array;
  headers: Record<string, string | number | string[]>;
}
type Asked = { answer: Answer; age: number } | { keep: (answer?: Answer | null) => void };

/** Whoever makes an answer has this long; then the others wait no more, whatever became of it. */
const MAKING_MS = 10_000;

/**
 * One reading for all who ask at the same moment. Whoever comes while a reading is under way waits for the next one,
 * so nobody is told of a state older than their own request.
 */
function together<T>(read: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null,
    next: Promise<T> | null = null;
  const start = () => {
    const reading = read().finally(() => {
      if (running === reading) running = null;
    });
    running = reading;
    return reading;
  };
  return () => {
    if (!running) return start();
    next ??= running
      .catch(() => {})
      .then(() => {
        next = null;
        return running ?? start();
      });
    return next;
  };
}

/** `version`: of everything public; null or a failure keeps nothing. `ms` and `bytes`: how long, and how much in all. */
export function keptAnswers({ version, ms, bytes }: { version: () => Promise<string | null>; ms: number; bytes: number }) {
  const kept = new Map<string, { at: number; answer: Answer }>();
  const making = new Map<string, Promise<boolean>>();
  const current = together(version);
  let known: string | null = null;
  let held = 0;

  const drop = (key: string) => {
    held -= kept.get(key)?.answer.body.byteLength ?? 0;
    kept.delete(key);
  };
  const give = (key: string) => {
    const found = kept.get(key);
    const age = found ? performance.now() - found.at : ms;
    return found && age < ms ? { answer: found.answer, age: Math.floor(age / 1000) } : null;
  };
  const find = async (key: string) => {
    const now = await current().catch(() => null);
    if (now !== known) {
      kept.clear();
      held = 0;
      known = now;
    }
    return give(key);
  };

  /**
   * The answer kept for `key`, or `keep`, to be called once: with the answer made, with null when it is for this request
   * alone, or with nothing when it was given up, and the next who waits makes it.
   */
  return async function ask(key: string): Promise<Asked> {
    // With nothing to give, the answer is made at once, as of the version last read: had that moved on, the next reading
    // drops it.
    if (known === null || give(key) || making.has(key)) {
      let found = await find(key);
      // Someone is working it out: wait for that, and for the next if something public changed meanwhile.
      for (let turn = 0; !found && turn < 3; turn++) {
        if (!(await making.get(key))) break;
        found = await find(key);
      }
      if (found) return found;
    }
    const asOf = known;
    // An answer that could not be kept was for one request alone: those who waited each make their own.
    if (asOf === null || making.has(key)) return { keep: () => {} };
    let done = (_again: boolean) => {};
    making.set(
      key,
      new Promise((resolve) => {
        done = resolve;
      }),
    );
    let called = false;
    const keep = (answer?: Answer | null) => {
      if (called) return;
      called = true;
      clearTimeout(late);
      making.delete(key);
      if (answer && asOf === known && answer.body.byteLength <= bytes / 8) {
        drop(key);
        kept.set(key, { at: performance.now(), answer });
        held += answer.body.byteLength;
        // The oldest stand first.
        for (const [old, { at }] of kept) {
          if (held <= bytes && performance.now() - at < ms) break;
          drop(old);
        }
      }
      done(answer !== null);
    };
    const late = setTimeout(keep, MAKING_MS).unref();
    return { keep };
  };
}
