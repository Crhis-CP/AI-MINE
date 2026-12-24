// For a repair that runs every minute over what is still to be done. An item that failed is tried again on the next run,
// as the failure may have been a passing one; from its second failure in a row it is left alone four minutes, then twice
// as long each time, a day at most, so one that fails for good is reported now and then, not every minute. Kept in this
// process only: a new release tries every item again.

export interface FailingItems {
  /** Whether to leave the item alone for now. */
  resting(id: string): boolean;
  failed(id: string): void;
  done(id: string): void;
}

export function failingItems(): FailingItems {
  const items = new Map<string, { times: number; until: number }>();
  return {
    resting: (id) => (items.get(id)?.until ?? 0) > Date.now(),
    failed(id) {
      const times = (items.get(id)?.times ?? 0) + 1;
      items.set(id, { times, until: times === 1 ? 0 : Date.now() + Math.min(2 ** times * 60_000, 86_400_000) });
    },
    done(id) {
      items.delete(id);
    },
  };
}
