import assert from "node:assert/strict";
import { test } from "node:test";
import { turns } from "../packages/backend/src/lib/turns.ts";

test("so much runs at once, so many wait, and the rest are told it is busy", async () => {
  const inTurn = turns({ atOnce: 2, waiting: 3, ms: 10_000, busy: () => new Error("busy") });
  let running = 0,
    most = 0;
  const work = (n: number) =>
    inTurn(async () => {
      most = Math.max(most, ++running);
      await new Promise(setImmediate);
      running--;
      if (n === 1) throw new Error("failed");
      return n;
    });
  const all = await Promise.allSettled([0, 1, 2, 3, 4, 5, 6].map(work));
  assert.deepEqual(
    all.map((one) => (one.status === "fulfilled" ? one.value : one.reason.message)),
    [0, "failed", 2, 3, 4, "busy", "busy"],
  );
  assert.equal(most, 2);
  assert.equal(await work(7), 7, "every place is free again");
});

test("whoever waits too long is told so and leaves the line", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const inTurn = turns({ atOnce: 1, waiting: 1, ms: 1000, busy: () => new Error("busy") });
  let finish = () => {};
  const long = inTurn(() => new Promise<void>((resolve) => (finish = resolve)));
  const tired = assert.rejects(
    inTurn(async () => {}),
    /busy/,
  );
  t.mock.timers.tick(1000);
  await tired;
  const next = inTurn(async () => "served");
  finish();
  await long;
  assert.equal(await next, "served");
});
