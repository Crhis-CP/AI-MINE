import { createHmac } from "node:crypto";
import { rateLimitClient } from "@amp/contracts/http-policy";

/**
 * Bounded anonymous-read rate guard. Only keyed digests stay in memory; raw client addresses are never logged.
 * Counts only matter within the current minute, so tables are replaced, never swept: nothing is deleted from a live
 * Map (no iteration, no tombstones to skip), and every request is one hash and at most two Map lookups.
 * Two generations bound memory at 2 × capacity: when the current table is full, it becomes the previous one and a new
 * table starts; a client seen in the previous table carries its count over on its next request. Every newcomer is
 * counted from its first request (and that first request is always served), so a network arriving after the table
 * filled is limited like any other; only a flood of more than 2 × capacity new networks within one minute can drop an
 * older count, and then only reset it, never refuse a reader.
 */
export function publicReadLimiter(secret: string, limit = 600, now: () => number = Date.now, capacity = 50_000) {
  let minute = Number.NaN,
    current = new Map<string, number>(),
    previous = new Map<string, number>();
  return (client: string): number => {
    const time = now(),
      window = Math.floor(time / 60_000);
    if (window !== minute) {
      minute = window;
      current = new Map();
      previous = new Map();
    }
    const key = createHmac("sha256", secret).update(rateLimitClient(client)).digest("hex");
    let seen = current.get(key);
    if (seen === undefined) {
      seen = previous.get(key) ?? 0;
      if (current.size >= capacity) {
        previous = current;
        current = new Map();
      }
    }
    const count = seen + 1;
    current.set(key, count);
    return count > limit ? 60 - Math.floor((time % 60_000) / 1000) : 0;
  };
}
