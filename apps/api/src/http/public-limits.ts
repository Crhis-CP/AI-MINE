import { createHmac } from "node:crypto";
import { rateLimitClient } from "@amp/contracts/http-policy";

/**
 * Bounded anonymous-read rate guard. Only keyed digests stay in memory; raw client addresses are never logged.
 * Counts only matter within the current minute, so the table is replaced when the minute turns instead of being swept:
 * nothing is ever deleted from a live table (no iteration, no tombstones to skip), and every request is one hash and
 * one Map lookup. When a flood of new networks fills the table within one minute, further newcomers are served
 * uncounted until the minute turns: a flood can never lock a reader out, and clients already tracked stay limited.
 */
export function publicReadLimiter(secret: string, limit = 600, now: () => number = Date.now, capacity = 50_000) {
  let minute = Number.NaN,
    clients = new Map<string, number>();
  return (client: string): number => {
    const time = now(),
      window = Math.floor(time / 60_000);
    if (window !== minute) {
      minute = window;
      clients = new Map();
    }
    const key = createHmac("sha256", secret).update(rateLimitClient(client)).digest("hex");
    const seen = clients.get(key);
    if (seen === undefined && clients.size >= capacity) return 0;
    const count = (seen ?? 0) + 1;
    clients.set(key, count);
    return count > limit ? 60 - Math.floor((time % 60_000) / 1000) : 0;
  };
}
