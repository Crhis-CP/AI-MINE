import { createHmac } from "node:crypto";
import { rateLimitClient } from "@amp/contracts/http-policy";

/** Bounded anonymous-read rate guard. Only keyed digests stay in memory; raw client addresses are never logged. */
export function publicReadLimiter(secret: string, limit = 600, now: () => number = Date.now, capacity = 50_000) {
  const clients = new Map<string, { window: number; count: number }>();
  return (client: string): number => {
    const time = now(),
      window = Math.floor(time / 60_000);
    const key = createHmac("sha256", secret).update(rateLimitClient(client)).digest("hex");
    if (!clients.has(key) && clients.size >= capacity) {
      for (const [id, value] of clients) if (value.window < window) clients.delete(id);
      // Still full within one minute: forget the longest-tracked client rather than refuse every newcomer, so a flood
      // of fresh addresses cannot shut readers out (it can only reset someone's count, never block them).
      for (const id of clients.keys()) {
        if (clients.size < capacity) break;
        clients.delete(id);
      }
    }
    const old = clients.get(key),
      value = old?.window === window ? old : { window, count: 0 };
    value.count += 1;
    clients.set(key, value);
    return value.count > limit ? 60 - Math.floor((time % 60_000) / 1000) : 0;
  };
}
