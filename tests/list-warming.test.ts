import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { Db } from "../packages/backend/src/db.ts";
import { watermarkCache, type WatermarkComputed } from "../packages/backend/src/publication/watermark-cache.ts";

// Recently read list pages are kept ready between readers (TASK-0799): computed again in the background before their
// validity ends or once the watermark moves, under the same rule as a request, and never used outside it.
const db = {} as Db;
function setup(ttlMs = 400) {
  const state = { version: "1", releaseAt: Number.POSITIVE_INFINITY, computed: [] as number[], keys: [] as string[], fail: false };
  const cache = watermarkCache<string>({
    watermark: async () => ({ version: state.version, releaseAt: state.releaseAt }),
    ttlMs,
    maxEntries: 10,
    maxRows: 100,
  });
  const recompute =
    (key: string) =>
    async (now: Date): Promise<WatermarkComputed<string>> => {
      if (state.fail) throw new Error("compute failed");
      state.computed.push(now.getTime());
      state.keys.push(key);
      return { value: `${key}@${state.version}:${now.getTime()}`, rows: 1 };
    };
  const read = (key: string, at = new Date()) => cache.read(key, at, db, () => recompute(key)(at), recompute(key));
  const warm = (windowMs = 5_000, maxKeys = 4) => cache.warm({ windowMs, maxKeys, leadMs: 150, intervalMs: 25, run: (fn) => fn(db) });
  return { state, cache, read, warm };
}

test("a key read recently is computed again before its validity ends, so later readers find it ready", async () => {
  const { state, read, warm } = setup();
  const stop = warm();
  try {
    await read("all");
    assert.equal(state.computed.length, 1);
    await sleep(1_000);
    const before = state.computed.length;
    assert.ok(before >= 3, `kept ready in the background (${before} computations)`);
    const value = await read("all");
    assert.equal(state.computed.length, before, "the reader computed nothing");
    // The value it got was computed for an instant at most one validity before the read.
    const at = Number(value.split(":")[1]);
    assert.ok(Date.now() - at < 400, `${Date.now() - at} ms old`);
  } finally {
    stop();
  }
});

test("a watermark change is computed again without waiting for the validity to end", async () => {
  const { state, read, warm } = setup(60_000);
  const stop = warm();
  try {
    await read("all");
    state.version = "2";
    await sleep(150);
    const before = state.computed.length;
    assert.equal(before, 2, "one computation under the new watermark");
    assert.match(await read("all"), /@2:/);
    assert.equal(state.computed.length, before);
  } finally {
    stop();
  }
});

test("without warming, or after it stops, a value is never used outside its validity", async () => {
  const { state, read, warm } = setup(200);
  await read("all");
  await sleep(250);
  await read("all");
  assert.equal(state.computed.length, 2, "no warming: the expired value was computed again by the reader");
  const stop = warm();
  stop();
  await sleep(250);
  await read("all");
  assert.equal(state.computed.length, 3, "stopped warming computes nothing");
  // A request for an instant before a warmed value's own instant computes for itself.
  const restart = warm();
  try {
    const early = new Date(Date.now() - 100);
    await sleep(300);
    const before = state.computed.length;
    assert.match(await read("all", early), new RegExp(`:${early.getTime()}$`));
    assert.equal(state.computed.length, before + 1);
  } finally {
    restart();
  }
});

test("only keys read within the window are kept, at most the most recent few, and failures leave readers to compute", async () => {
  const { state, read, warm } = setup(200);
  const stop = warm(300, 2);
  try {
    await read("a");
    await read("b");
    await read("c");
    state.keys.length = 0;
    await sleep(250);
    assert.ok(state.keys.includes("b") && state.keys.includes("c"), state.keys.join());
    assert.ok(!state.keys.includes("a"), "only the two most recently read keys are kept");
    await sleep(600);
    // Past the window nothing is computed again.
    const settled = state.keys.length;
    await sleep(300);
    assert.equal(state.keys.length, settled, "no key read within the window");
    state.fail = true;
    await read("d").catch(() => {});
    state.fail = false;
    await sleep(100);
    assert.match(await read("d"), /^d@/);
  } finally {
    stop();
  }
});

test("a reader joining a background computation that fails computes for itself", async () => {
  let version = "1";
  const cache = watermarkCache<string>({
    watermark: async () => ({ version, releaseAt: Number.POSITIVE_INFINITY }),
    ttlMs: 60_000,
    maxEntries: 10,
    maxRows: 100,
  });
  let fail: (error: Error) => void = () => {};
  let started = false;
  const background = () =>
    new Promise<WatermarkComputed<string>>((_, reject) => {
      started = true;
      fail = reject;
    });
  const own = async (): Promise<WatermarkComputed<string>> => ({ value: `own@${version}`, rows: 1 });
  const stop = cache.warm({ windowMs: 5_000, maxKeys: 4, leadMs: 100, intervalMs: 20, run: (fn) => fn(db) });
  try {
    await cache.read("all", new Date(), db, own, background);
    // The watermark moves: warming starts the background computation, which blocks and then fails.
    version = "2";
    while (!started) await sleep(10);
    const reading = cache.read("all", new Date(), db, own, background);
    await sleep(10);
    fail(new Error("background failed"));
    assert.equal(await reading, "own@2");
  } finally {
    stop();
  }
});
