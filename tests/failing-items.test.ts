// How long an item that keeps failing is left alone by the repairs that run every minute (lib/failing.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { failingItems } from "../packages/backend/src/lib/failing.ts";

test("an item that failed once is tried again at once, one that keeps failing rests longer each time, a day at most", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const items = failingItems();
  const rests: number[] = [];
  for (let failure = 1; failure <= 13; failure++) {
    items.failed("bad");
    let minutes = 0;
    for (; items.resting("bad"); minutes++) t.mock.timers.tick(60_000);
    rests.push(minutes);
  }
  assert.deepEqual(rests, [0, 4, 8, 16, 32, 64, 128, 256, 512, 1024, 1440, 1440, 1440]);
  assert.equal(items.resting("good"), false);
  // Read once, it starts afresh.
  items.done("bad");
  items.failed("bad");
  assert.equal(items.resting("bad"), false);
});
