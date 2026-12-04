import { createHmac } from "node:crypto";
import { rateLimitClient } from "@amp/contracts/http-policy";

/**
 * Bounded anonymous-read rate guard. Only keyed digests stay in memory; raw client addresses are never logged.
 * Every request does a constant amount of work, full or not: entries sit in the order they entered their current
 * window (a client is moved to the end when its window turns), so the front always holds the oldest window. Each request
 * drops at most two stale entries from the front, and a newcomer to a full table pushes out the front one: a flood of
 * fresh addresses can only reset the longest-tracked count, never refuse a reader.
 */
export function publicReadLimiter(secret: string, limit = 600, now: () => number = Date.now, capacity = 50_000) {
  const clients = new Map<string, { window: number; count: number }>();
  return (client: string): number => {
    const time = now(),
      window = Math.floor(time / 60_000);
    const key = createHmac("sha256", secret).update(rateLimitClient(client)).digest("hex");
    for (let i = 0; i < 2; i++) {
      const first = clients.entries().next();
      if (first.done || first.value[1].window >= window) break;
      clients.delete(first.value[0]);
    }
    let value = clients.get(key);
    if (value?.window !== window) {
      if (value) clients.delete(key);
      else if (clients.size >= capacity) clients.delete(clients.keys().next().value as string);
      value = { window, count: 0 };
      clients.set(key, value);
    }
    value.count += 1;
    return value.count > limit ? 60 - Math.floor((time % 60_000) / 1000) : 0;
  };
}
