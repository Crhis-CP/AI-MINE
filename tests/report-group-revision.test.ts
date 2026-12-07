import assert from "node:assert/strict";
import { test } from "node:test";
import { beijingDate } from "@amp/contracts/time";
import { shortHash } from "../packages/backend/src/lib/ids.ts";
import { listRevision } from "../packages/backend/src/publication/report-group-reading.ts";

// The grouped list is recomputed whenever its shared copy ends (TASK-0796): the cursor revision is hashed piece by
// piece and day counts reuse one date string per Beijing day. Both must give exactly what they gave before, or cursors
// issued just before a release would stop matching.

test("the list revision is the digest of the joined card text, piece by piece", () => {
  const joined = (list: { key: string; members: { id: string; revision: number }[] }[]) =>
    shortHash(list.map((g) => [g.key, ...g.members.map((m) => `${m.id}:${m.revision}`)].join(",")).join("|"), 16);
  assert.equal(listRevision([]), joined([]));
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31);
  for (let round = 0; round < 50; round++) {
    const list = Array.from({ length: next() % 40 }, (_, g) => ({
      key: `${"raf"[next() % 3]}${g}-${next()}`,
      members: Array.from({ length: 1 + (next() % 4) }, () => ({ id: `id${next()}`, revision: next() % 9 })),
    }));
    assert.equal(listRevision(list), joined(list));
  }
});

test("the Beijing day index names the same day as beijingDate", () => {
  const offset = 8 * 3600_000,
    day = 86_400_000;
  // Around Beijing midnights (16:00 UTC), before and after 1970, and at millisecond edges.
  const instants = [0, -1, 1, Date.UTC(1969, 11, 31, 16), Date.UTC(1969, 11, 31, 15, 59, 59, 999), Date.UTC(2026, 11, 5, 16) - 1];
  for (let d = 0; d < 800; d++) {
    const midnight = Date.UTC(2025, 0, 1, 16) + d * day;
    instants.push(midnight - 1, midnight, midnight + 1, midnight + day / 2);
  }
  const names = new Map<number, string>();
  for (const at of instants) {
    const index = Math.floor((at + offset) / day);
    const name = names.get(index) ?? beijingDate(at);
    names.set(index, name);
    assert.equal(name, beijingDate(at), new Date(at).toISOString());
  }
});
