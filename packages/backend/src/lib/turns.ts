/** Work of which only so much runs at once: `waiting` more stand in line for up to `ms`, and whoever finds the line full, or waits longer, gets `busy`. */
export function turns({ atOnce, waiting, ms, busy }: { atOnce: number; waiting: number; ms: number; busy: () => Error }) {
  const line: Array<() => void> = [];
  let running = 0;
  const turn = () =>
    new Promise<void>((resolve, reject) => {
      const late = setTimeout(() => {
        line.splice(line.indexOf(go), 1);
        reject(busy());
      }, ms);
      const go = () => {
        clearTimeout(late);
        resolve();
      };
      line.push(go);
    });
  return async function inTurn<T>(work: () => Promise<T>): Promise<T> {
    if (running < atOnce) running++;
    else if (line.length < waiting) await turn();
    else throw busy();
    try {
      return await work();
    } finally {
      // The place goes to the next in line, or is free.
      const next = line.shift();
      if (next) next();
      else running--;
    }
  };
}
