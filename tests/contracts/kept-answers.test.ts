import assert from "node:assert/strict";
import { test } from "node:test";
import { type Answer, keptAnswers } from "@amp/contracts/kept-answers";

const page = (text: string): Answer => ({ body: Buffer.from(text), headers: { etag: text } });
const said = (asked: Awaited<ReturnType<ReturnType<typeof keptAnswers>>>) => ("answer" in asked ? Buffer.from(asked.answer.body).toString() : "make it");
/** Makes the answer for `key`, which must not be there. */
async function make(ask: ReturnType<typeof keptAnswers>, key: string, answer: Answer | null) {
  const asked = await ask(key);
  assert.ok("keep" in asked, `${key} is already kept`);
  asked.keep(answer);
}

test("an answer is given again until something public changes, or its time is up", async () => {
  let version: string | null = "1";
  const ask = keptAnswers({ version: async () => version, ms: 60_000, bytes: 1000 });
  await make(ask, "/a", page("first"));
  assert.equal(said(await ask("/a")), "first");
  assert.equal(said(await ask("/b")), "make it", "each address has its own");
  version = "2";
  await make(ask, "/a", page("second"));
  assert.equal(said(await ask("/a")), "second");
  version = null;
  assert.equal(said(await ask("/a")), "make it", "without a version nothing is given, and nothing is kept");
  await make(ask, "/a", page("unknown"));
  version = "2";
  assert.equal(said(await ask("/a")), "make it");

  const brief = keptAnswers({ version: async () => "1", ms: 0, bytes: 1000 });
  await make(brief, "/a", page("first"));
  assert.equal(said(await brief("/a")), "make it");
});

test("a cache on the way holds an answer given again only for what is left of its time", async (t) => {
  let now = 0;
  t.mock.method(performance, "now", () => now);
  const ask = keptAnswers({ version: async () => "1", ms: 15_000, bytes: 1000 });
  await make(ask, "/a", { body: Buffer.from("a"), headers: { "cache-control": "public, max-age=5, s-maxage=30, stale-while-revalidate=60", etag: "a" } });
  now = 11_200;
  const asked = await ask("/a");
  assert.ok("answer" in asked);
  assert.deepEqual(asked.answer.headers, { "cache-control": "public, max-age=0, s-maxage=18, stale-while-revalidate=60", etag: "a", age: 0 });
});

test("a version that cannot be read keeps nothing and refuses nobody", async () => {
  let broken = false;
  const ask = keptAnswers({
    version: async () => {
      if (broken) throw new Error("no database");
      return "1";
    },
    ms: 60_000,
    bytes: 1000,
  });
  await make(ask, "/a", page("first"));
  broken = true;
  assert.equal(said(await ask("/a")), "make it");
  broken = false;
  assert.equal(said(await ask("/a")), "make it", "what was kept before is not trusted again");
});

test("those who ask together wait for the one who makes it; what is for one alone is not shared", async () => {
  const ask = keptAnswers({ version: async () => "1", ms: 60_000, bytes: 1000 });
  const first = await ask("/a");
  const others = Promise.all([ask("/a"), ask("/a"), ask("/a")]);
  assert.ok("keep" in first);
  first.keep(page("shared"));
  assert.deepEqual((await others).map(said), ["shared", "shared", "shared"]);

  const own = await ask("/me");
  const next = Promise.all([ask("/me"), ask("/me")]);
  await new Promise(setImmediate);
  assert.ok("keep" in own);
  own.keep(null);
  own.keep(page("too late"));
  assert.deepEqual((await next).map(said), ["make it", "make it"]);
});

test("when the one who makes it gives up, the next makes it and the rest wait for that", async () => {
  const ask = keptAnswers({ version: async () => "1", ms: 60_000, bytes: 1000 });
  const first = await ask("/a");
  const others = [ask("/a"), ask("/a"), ask("/a")];
  assert.ok("keep" in first);
  first.keep();
  const next = await others[0]!;
  assert.ok("keep" in next);
  next.keep(page("made after all"));
  assert.deepEqual((await Promise.all(others.slice(1))).map(said), ["made after all", "made after all"]);
});

test("those released together by one who gives up still leave the making to one", async () => {
  const readings: Array<() => void> = [];
  const ask = keptAnswers({ version: () => new Promise((resolve) => readings.push(() => resolve("1"))), ms: 60_000, bytes: 1000 });
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      for (const read of readings.splice(0)) read();
      await new Promise(setImmediate);
    }
  };
  const [first, elsewhere] = [ask("/a"), ask("/b")];
  await settle();
  const [making, other] = [await first, await elsewhere];
  assert.ok("keep" in making && "keep" in other);
  other.keep(page("b"));
  const others = Array.from({ length: 20 }, () => ask("/a"));
  await settle();
  // The version is being read, for another address, as the making is given up.
  void ask("/b");
  making.keep();
  let made = 0;
  for (const other of others)
    void other.then((asked) => {
      if ("keep" in asked) made++;
    });
  await settle();
  assert.equal(made, 1);
});

test("one who never says what became of it holds nobody up for good", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const ask = keptAnswers({ version: async () => "1", ms: 60_000, bytes: 1000 });
  const lost = await ask("/a");
  const waiting = ask("/a");
  await new Promise(setImmediate);
  t.mock.timers.tick(10_000);
  const next = await waiting;
  assert.ok("keep" in lost && "keep" in next);
  next.keep(page("made by the next"));
  lost.keep(page("too late"));
  assert.equal(said(await ask("/a")), "made by the next");
});

test("an answer worked out before a change is not given after it", async () => {
  let version = "1",
    readings = 0;
  const read = async () => {
    readings++;
    return version;
  };
  const ask = keptAnswers({ version: read, ms: 60_000, bytes: 1000 });
  const before = await ask("/a");
  assert.ok("keep" in before);
  version = "2";
  // Nothing is kept for this address: it is made without asking what everything stands at, so the change is not known yet.
  const other = await ask("/b");
  assert.equal(readings, 1);
  assert.ok("keep" in other);
  before.keep(page("old"));
  other.keep(page("as of 1, though it may be newer"));
  assert.equal(said(await ask("/a")), "make it");
  assert.equal(said(await ask("/b")), "make it");
});

test("a change that becomes known while an answer is made leaves that answer out", async () => {
  let version = "1";
  const ask = keptAnswers({ version: async () => version, ms: 60_000, bytes: 1000 });
  const kept = await ask("/kept");
  assert.ok("keep" in kept);
  kept.keep(page("kept"));
  const slow = await ask("/slow");
  assert.ok("keep" in slow);
  version = "2";
  assert.equal(said(await ask("/kept")), "make it");
  slow.keep(page("old"));
  assert.equal(said(await ask("/slow")), "make it");
});

test("whoever asks while the version is being read waits for the next reading: never older than the request", async () => {
  const readings: Array<(version: string) => void> = [];
  const ask = keptAnswers({ version: () => new Promise((resolve) => readings.push(resolve)), ms: 60_000, bytes: 1000 });
  const first = ask("/a");
  const later = [ask("/a"), ask("/b"), ask("/c")];
  assert.equal(readings.length, 1);
  readings[0]!("1");
  const made = await first;
  assert.ok("keep" in made);
  made.keep(page("of 1"));
  await new Promise(setImmediate);
  assert.equal(readings.length, 2, "one reading for all three");
  readings[1]!("2");
  assert.equal(said(await later[0]!), "make it");
  await Promise.all(later);
});

test("the oldest go when there is no more room; one that would fill it alone is not kept", async () => {
  const ask = keptAnswers({ version: async () => "1", ms: 60_000, bytes: 88 });
  for (const key of ["a", "b", "c", "d", "e", "f", "g", "h"]) await make(ask, key, page(key.repeat(10)));
  await make(ask, "i", page("i".repeat(10)));
  assert.equal(said(await ask("a")), "make it");
  assert.equal(said(await ask("b")), "b".repeat(10));
  await make(ask, "big", page("x".repeat(12)));
  assert.equal(said(await ask("big")), "make it");
});
