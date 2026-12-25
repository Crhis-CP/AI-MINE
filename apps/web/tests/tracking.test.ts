// What the browser keeps of the events and laws its reader tracks (TASK-1043, TASK-1071, app/lib/tracking.ts): the place
// in each one, what has happened since, the number beside 追踪, when they were last on the tracking page, and the backup
// that carries it. Then what the board makes of it (reader/tracking/model.ts): the columns, their order, and what its
// headline may say.
// The page itself is checked in reader-tracking.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { afterEach, type TestContext, test } from "node:test";
import { V3Stories, V3StoryCard } from "@amp/contracts/http/v3";
import { beijingDate } from "@amp/contracts/time";
import { exportBundle, importBundle } from "../reader/lib/backup.ts";
import { getStarred, KEYS, readAfresh, removeStar } from "../reader/lib/local-state.ts";
import {
  getTracking,
  markOf,
  noteMoved,
  noteVisit,
  placeIn,
  seeTracked,
  setDone,
  toggleTracked,
  type TrackedRef,
  trackedRefs,
} from "../reader/lib/tracking.ts";
import { checkTracked, noteReading, readStories, readTracked, type TrackedStory, type TrackedThing, type TrackingRead } from "../reader/lib/tracking-check.ts";
import { placeOf, progressSince } from "../reader/lib/tracking-progress.ts";
import { dueAmong, headline, type Lane, lanes, matches, trackedThings } from "../reader/tracking/model.ts";
import { law, lawsFrom, nextDay } from "./law-progress.ts";

const NOW = Date.parse("2026-12-22T04:00:00.000Z");
const HOUR = 3_600_000,
  DAY = 24 * HOUR;
const iso = (hoursAgo: number, now = NOW) => new Date(now - hoursAgo * HOUR).toISOString();

/** A browser whose clock stands at `now`. */
function browser(t: TestContext, stored: Record<string, unknown> = {}, now = NOW) {
  const values = new Map(Object.entries(stored).map(([key, value]) => [key, typeof value === "string" ? value : JSON.stringify(value)]));
  let denied = false;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { origin: "https://reader.invalid" },
      localStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => {
          if (denied) throw new Error("QuotaExceeded");
          values.set(key, value);
        },
        removeItem: (key: string) => void values.delete(key),
      },
    },
  });
  t.mock.timers.enable({ apis: ["Date"], now });
  readAfresh();
  return {
    values,
    deny: () => {
      denied = true;
    },
    later: (hours: number) => t.mock.timers.setTime(Date.now() + hours * HOUR),
  };
}
afterEach(() => void Reflect.deleteProperty(globalThis, "window"));

type Next = TrackedStory["next"][number];
/**
 * An event whose steps were first reported so many hours ago, newest first: `f3, f2, f1`. The site had each as it was
 * reported, but for those `had` puts otherwise: so many hours ago, or null for before it kept the time.
 */
function event(
  id: string,
  hoursAgo: number[],
  more: { title?: string; next?: Next[]; count?: number; first?: number; had?: Record<number, number | null> } = {},
): TrackedStory {
  const count = more.count ?? hoursAgo.length;
  const step = (n: number, ago: number) => {
    const had = more.had?.[n];
    return {
      fact_id: `${id}-f${n}`,
      title: `合成进展${n}`,
      day: beijingDate(iso(ago)),
      occurred_at: null,
      first_report_at: iso(ago),
      first_public_at: had === null ? null : iso(had ?? ago),
      report_count: 1,
    };
  };
  const developments = hoursAgo.map((ago, i) => step(count - i, ago));
  return V3StoryCard.parse({
    id,
    title: more.title ?? `合成事件${id}`,
    status: "active",
    latest: developments[0]!.title,
    report_count: count,
    source_count: 1,
    official_count: 0,
    first_report_at: iso(more.first ?? hoursAgo.at(-1)!),
    latest_at: iso(hoursAgo[0]!),
    key_changes: [],
    next: more.next ?? [],
    development_count: count,
    developments,
    first_development: count > developments.length ? step(1, more.first!) : null,
  });
}
const saved = <T extends "item" | "story" | "policy" = "story">(id: string, hoursAgo: number, type: T = "story" as T) => ({ type, id, savedAt: iso(hoursAgo) });
const reading = (found: Record<string, TrackedThing>, more: Partial<TrackingRead> = {}): TrackingRead => ({
  askedAt: Date.now(),
  found: new Map(Object.entries(found)),
  gone: new Set(),
  failed: new Set(),
  ...more,
});
const changed = () => getTracking().check?.changed ?? [];
const names = (steps: readonly { fact_id: string }[]) => steps.map((step) => step.fact_id);

test("an event is tracked from the step it stands at; stopping keeps the place only for a change of mind", (t) => {
  const { values, deny } = browser(t);
  assert.equal(placeIn("a"), null);
  assert.deepEqual(toggleTracked("a", { at: iso(2), step: "a-f3" }), { ok: true, added: true });
  assert.deepEqual(trackedRefs(), [{ id: "a", type: "story", savedAt: iso(0) }], "one list with the saved articles, by reference");
  assert.deepEqual(placeIn("a"), { at: iso(2), step: "a-f3" });
  assert.deepEqual(toggleTracked("a"), { ok: true, added: false });
  assert.deepEqual([getStarred(), placeIn("a")], [[], null]);
  // The next visit to the tracking page forgets the place in what is no longer tracked.
  assert.ok(getTracking().marks.a);
  noteVisit();
  assert.deepEqual(getTracking().marks, {});
  // From a page that cannot tell how the event stands, or when the site had it: from this moment on.
  toggleTracked("c");
  toggleTracked("d", { step: "d-f1" });
  assert.deepEqual([placeIn("c"), placeIn("d")], [{ at: iso(0) }, { at: iso(0), step: "d-f1" }]);
  // What the browser refuses to keep is not said to be tracked.
  deny();
  assert.deepEqual(toggleTracked("b", { step: "b-f1" }), { ok: false, message: "浏览器暂时无法保存收藏。" });
  assert.equal(placeIn("b"), null);
  assert.doesNotMatch([...values.values()].join(), /合成/, "no title or other content is kept");
});

test("stored places that cannot be read are left out, and the events start from the day they were saved", (t) => {
  const { values } = browser(t, {
    [KEYS.starred]: [saved("a", 30), saved("b", 40)],
    [KEYS.tracking]: {
      marks: { a: { at: "yesterday" }, b: { at: iso(1), step: "bad step!", done: 5, into: "c" }, "bad id!": { at: iso(1) } },
      visit: 3,
      check: "x",
    },
  });
  assert.deepEqual(getTracking(), { marks: { b: { at: iso(1), into: "c" } }, visit: null, check: null });
  assert.deepEqual(markOf(trackedRefs()[0]!), { at: iso(30) });
  values.set(KEYS.tracking, "{broken");
  readAfresh();
  assert.deepEqual(getTracking(), { marks: {}, visit: null, check: null });
  assert.equal(trackedRefs().length, 2, "what is tracked is not lost with it");
});

test("new to the reader is what has come to stand above the step they saw, and what the site had only after that", () => {
  const story = event("a", [2, 20, 50]);
  const since = (mark: { at: string; step?: string }, of = story) => {
    const { steps, more, before } = progressSince(of, mark);
    return [names(steps), before?.fact_id ?? null, more];
  };
  assert.deepEqual(placeOf(story.developments), { at: iso(2), step: "a-f3" });
  assert.deepEqual(since({ at: iso(2), step: "a-f3" }), [[], "a-f3", false]);
  assert.deepEqual(since({ at: iso(50), step: "a-f1" }), [["a-f3", "a-f2"], "a-f1", false]);
  assert.deepEqual(since({ at: iso(-9), step: "a-f1" }), [["a-f3", "a-f2"], "a-f1", false], "above it, whatever the clock said");
  assert.deepEqual(since({ at: iso(24) }), [["a-f3", "a-f2"], "a-f1", false], "saved before places were kept");
  assert.deepEqual(since({ at: iso(24), step: "merged-away" }), [["a-f3", "a-f2"], "a-f1", false]);
  assert.deepEqual(since({ at: iso(1) }), [[], "a-f3", false]);
  assert.deepEqual(since({ at: iso(90) }), [["a-f3", "a-f2", "a-f1"], null, false], "all of it is new to them");
  // Further behind than the answer lists: more than these, and the first of all where that was known.
  const long = event("b", [2, 4, 6], { count: 30, first: 400 });
  assert.deepEqual(since({ at: iso(400), step: "b-f1" }, long), [["b-f30", "b-f29", "b-f28"], "b-f1", true]);
  assert.deepEqual(since({ at: iso(500) }, long), [["b-f30", "b-f29", "b-f28"], null, true]);
});

test("a step reported late is new although it stands under the one the reader saw; what they were shown is not, however late it came", () => {
  // f3 is what the reader saw last. The site had f2 only an hour ago; f1 it had late too, but before they looked.
  const late = event("a", [20, 60, 90], { had: { 2: 1, 1: 15 } });
  const shown = event("a", [20, 90], { had: { 2: 20, 1: 15 } });
  assert.deepEqual(placeOf(shown.developments), { at: iso(15), step: "a-f2" }, "at the newest step, knowing of the last to arrive");
  const since = progressSince(late, { at: iso(15), step: "a-f3" });
  assert.deepEqual([names(since.steps), since.before?.fact_id], [["a-f2"], "a-f3"]);
  // With one above as well, both; the step it stood at then stays the one between them.
  const both = progressSince(event("a", [3, 20, 60, 90], { had: { 2: 1, 1: 15 } }), { at: iso(15), step: "a-f3" });
  assert.deepEqual([names(both.steps), both.before?.fact_id], [["a-f4", "a-f2"], "a-f3"]);
  // From before the site kept the time: it had it long ago. An event of such steps only leaves the clock to go by.
  const old = event("b", [30, 60], { had: { 1: null, 2: null } });
  assert.deepEqual(names(progressSince(old, { at: iso(90) }).steps), []);
  assert.deepEqual(placeOf(old.developments), { step: "b-f2" });
});

test("a check counts the events that have moved; opening one or marking it done takes it off, and a new step brings it back", (t) => {
  const { later } = browser(t, { [KEYS.starred]: [saved("a", 30), saved("b", 30), saved("c", 30)] });
  const a = event("a", [2, 50]),
    b = event("b", [40]),
    c = event("c", [3, 60]);
  noteReading(reading({ a, b, c }));
  assert.deepEqual(changed(), ["a", "c"]);
  assert.deepEqual(getTracking().marks.b, { at: iso(40), step: "b-f1" }, "one that has not moved: from now on its steps tell, not the clock");
  assert.equal(getTracking().marks.a?.step, undefined, "one that has: still counted from when it was saved");

  later(1);
  seeTracked("a", placeOf(a.developments));
  assert.deepEqual(changed(), ["c"]);
  assert.deepEqual(placeIn("a"), { at: iso(2), step: "a-f2" });
  setDone(["c"], placeOf(c.developments));
  assert.deepEqual(changed(), []);
  assert.deepEqual(placeIn("c"), { at: iso(3), step: "c-f2", done: iso(-1) });
  // Looked at again as it stood: still done. Put back: not done, and still nothing new in it.
  later(1);
  seeTracked("c", placeOf(c.developments));
  assert.equal(placeIn("c")?.done, iso(-1));
  setDone(["c"], null);
  assert.deepEqual(placeIn("c"), { at: iso(3), step: "c-f2" });
  setDone(["c"], placeOf(c.developments));

  // It takes another step, of whatever day: counted again, and once that is seen it is no longer done.
  for (const moved of [event("c", [0.5, 3, 60]), event("c", [0.5, 3, 30, 60], { had: { 2: 0.2 } })]) {
    later(1);
    noteReading(reading({ a, b, c: moved }));
    assert.deepEqual(changed(), ["c"]);
    assert.ok(placeIn("c")?.done);
    seeTracked("c", placeOf(moved.developments));
    assert.equal(placeIn("c")?.done, undefined);
    noteReading(reading({ a, b, c: moved }));
    assert.deepEqual(changed(), []);
    setDone(["c"], placeOf(moved.developments));
  }
  // An event that is not tracked leaves nothing behind when it is opened.
  seeTracked("z", { step: "z-f1" });
  assert.equal(getTracking().marks.z, undefined);
});

test("a page from earlier does not take the reader back; one that cannot say how an event stands clears what was known of it", (t) => {
  browser(t, { [KEYS.starred]: [saved("a", 60)] });
  const before = event("a", [20, 50]),
    now = event("a", [2, 20, 50]);
  seeTracked("a", placeOf(now.developments));
  seeTracked("a", placeOf(before.developments));
  assert.deepEqual(placeIn("a"), { at: iso(2), step: "a-f3" });
  noteReading(reading({ a: now }));
  assert.deepEqual(changed(), []);
  // The old event page names the step but not when the site had it.
  const next = event("a", [1, 2, 20, 50]);
  noteReading(reading({ a: next }));
  assert.deepEqual(changed(), ["a"]);
  seeTracked("a", { step: "a-f4" });
  assert.deepEqual([changed(), placeIn("a")], [[], { at: iso(0), step: "a-f4" }]);
  noteReading(reading({ a: next }));
  assert.deepEqual(changed(), []);
});

test("a reading that failed keeps what was known, and one older than the reader's own look at an event does not count", (t) => {
  const { later } = browser(t, { [KEYS.starred]: [saved("a", 30), saved("b", 30)] });
  const a = event("a", [2, 50]),
    b = event("b", [3, 50]);
  noteReading(reading({ a, b }));
  assert.deepEqual(changed(), ["a", "b"]);
  noteReading(reading({ a }, { failed: new Set(["b"]) }));
  assert.deepEqual(changed(), ["a", "b"]);
  // Not public any more: nothing to look at.
  noteReading(reading({ a }, { gone: new Set(["b"]) }));
  assert.deepEqual(changed(), ["a"]);
  // Asked, then opened by the reader, then answered with what was so when it was asked.
  const asked = Date.now(),
    opened = event("a", [0.001, 2, 50]);
  later(0.01);
  seeTracked("a", placeOf(opened.developments));
  noteReading(reading({ a, b }, { askedAt: asked }));
  assert.deepEqual([changed(), placeIn("a")?.step], [["b"], "a-f3"]);
  // The same from a page that could not say how it stood: the answer does not stand in for what they saw.
  seeTracked("a");
  noteReading(reading({ a, b }, { askedAt: asked }));
  assert.deepEqual([changed(), placeIn("a")], [["b"], { at: iso(-0.01) }]);
});

test("two tracked events merged into one are one change, one place, and one to stop", (t) => {
  const { later } = browser(t, { [KEYS.starred]: [saved("a", 30), saved("b", 60), saved("n1", 5, "item")] });
  const one = event("a", [2, 40, 70]);
  noteReading(reading({ a: one, b: one }));
  assert.equal(changed().length, 1);
  assert.equal(getTracking().marks.b?.into, "a");
  assert.deepEqual(placeIn("a"), { at: iso(30) }, "of the two places, the furthest");
  later(1);
  seeTracked("a", placeOf(one.developments));
  assert.deepEqual([changed(), getTracking().marks.a?.step, getTracking().marks.b?.step], [[], "a-f3", "a-f3"]);
  assert.deepEqual(toggleTracked("a"), { ok: true, added: false });
  assert.deepEqual(
    getStarred().map((ref) => ref.id),
    ["n1"],
  );
});

test("the number counts what the board shows as changed: of events merged into one, from the furthest place in it", (t) => {
  // Both are saved; b was then merged into a. The reader has seen all of it under a, and long ago only some of b.
  const one = event("a", [2, 40, 70]);
  const refs = [saved("b", 90), saved("a", 90)];
  browser(t, {
    [KEYS.starred]: refs,
    [KEYS.tracking]: { version: 1, marks: { a: placeOf(one.developments), b: { at: iso(70), step: "a-f1" } }, visit: null, check: null },
  });
  const read = reading({ a: one, b: one });
  noteReading(read);
  const shown = () => lanes(trackedThings(trackedRefs(), read.found, getTracking().marks, TODAY)).changed.length;
  assert.deepEqual([changed().length, shown()], [0, 0]);
  const moved = event("a", [1, 2, 40, 70]);
  read.found.set("a", moved).set("b", moved);
  noteReading(read);
  assert.deepEqual([changed().length, shown()], [1, 1]);
});

test("a law is tracked like an event; saved under the number it had in the library, it is the same law", (t) => {
  browser(t, { [KEYS.starred]: [saved("pol_7", 40, "policy")] });
  noteMoved("pol_8", "ar-law-8");
  assert.deepEqual(getTracking().marks, {}, "nothing is noted of what is not tracked");
  assert.equal(placeIn("ar-law-7"), null);
  noteMoved("pol_7", "ar-law-7");
  assert.deepEqual(placeIn("ar-law-7"), { at: iso(40), into: "ar-law-7" }, "from the moment it was saved");
  assert.deepEqual(toggleTracked("ar-law-7"), { ok: true, added: false });
  assert.deepEqual([getStarred(), placeIn("ar-law-7")], [[], null]);
  toggleTracked("ar-law-7", {}, "policy");
  assert.deepEqual(trackedRefs(), [{ id: "ar-law-7", type: "policy", savedAt: iso(0) }]);
});

test("a visit lasts while the page is looked at; the next one knows when the last ended", (t) => {
  const { later } = browser(t);
  noteVisit();
  assert.deepEqual(getTracking().visit, { at: iso(0), before: null, changed: false });
  later(0.4);
  noteVisit();
  assert.deepEqual(getTracking().visit, { at: iso(-0.4), before: null, changed: false }, "the same visit");
  later(20);
  noteVisit();
  assert.deepEqual(getTracking().visit, { at: iso(-20.4), before: iso(-0.4), changed: false });
  later(-10);
  noteVisit();
  assert.equal(getTracking().visit?.before, null, "a clock put back: no last time to count from");
});

test("the events are asked for sixty at a time; each answer is told apart", async (t) => {
  browser(t);
  const ids = Array.from({ length: 130 }, (_, i) => `s${i}`);
  const asked: string[][] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    assert.equal(`${url.origin}${url.pathname}`, "https://reader.invalid/api/v3/stories");
    const batch = url.searchParams.get("ids")!.split(",");
    asked.push(batch);
    if (batch[0] === "s60") return new Response("{}", { status: 503 });
    // s1 is not public any more, s2 has become s0, and s3 is not mentioned at all.
    const items = batch.filter((id) => !["s1", "s2", "s3"].includes(id)).map((id) => event(id, [5]));
    return Response.json(
      V3Stories.parse({
        content_version: "1",
        generated_at: iso(0),
        items,
        moved: batch.includes("s2") ? [{ from: "s2", to: "s0" }] : [],
        unavailable_ids: batch.includes("s1") ? ["s1"] : [],
      }),
    );
  });
  const read = await readStories(ids, AbortSignal.timeout(5_000));
  assert.deepEqual(
    asked.map((batch) => batch.length),
    [60, 60, 10],
  );
  assert.equal(read.found.get("s2")?.id, "s0");
  assert.deepEqual([...read.gone], ["s1"]);
  assert.deepEqual(
    [...read.failed].sort(),
    ["s3", ...ids.slice(60, 120)].sort(),
    "a request that failed fails only its own; one left without an answer is not taken for gone",
  );
  assert.equal(read.found.size + read.gone.size + read.failed.size, ids.length);
});

test("events and laws are asked for where each is told; one that cannot be read takes nothing from the other", async (t) => {
  const refs = [saved("a", 30), saved("pol_7", 900, "policy"), saved("ar-set", 900, "policy"), saved("pol_9", 900, "policy"), saved("n1", 5, "item")];
  browser(t, { [KEYS.starred]: refs, [KEYS.tracking]: { version: 1, marks: {}, visit: null, check: { at: iso(1), changed: ["ar-set"] } } });
  const amended = law("ar-law-7", [
      { day: "2026-12-10", title: "合成令 9 改了它" },
      { day: "2025-03-01", title: "公布" },
    ]),
    set = law("ar-set", [{ day: "2026-12-20", title: "合成令 9：又改了一条" }], { kind: "rule_set", title_en: "Synthetic rules", label: null, status: null });
  let down = true;
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const { pathname, searchParams } = new URL(input);
    const ids = searchParams.get("ids")!;
    asked.push(`${pathname} ${ids}`);
    if (pathname === "/api/v3/stories")
      return Response.json(V3Stories.parse({ content_version: "1", generated_at: iso(0), items: [event("a", [40, 50])], moved: [], unavailable_ids: [] }));
    if (down) return new Response("", { status: 503 });
    return Response.json(lawsFrom(ids, (id) => (id === "pol_7" ? amended : id === "ar-set" ? set : null)));
  });
  const first = await readTracked(trackedRefs(), AbortSignal.timeout(5_000));
  assert.deepEqual(asked, ["/api/v3/stories a", "/api/v3/policies/progress pol_7,ar-set,pol_9"], "the saved article is not asked about");
  assert.deepEqual([[...first.found.keys()], [...first.failed].sort(), [...first.gone]], [["a"], ["ar-set", "pol_7", "pol_9"], []]);
  noteReading(first);
  assert.deepEqual(changed(), ["ar-set"], "what could not be read is as it was");
  down = false;
  const second = await readTracked(trackedRefs(), AbortSignal.timeout(5_000));
  assert.deepEqual([[...second.found.keys()].sort(), [...second.failed], [...second.gone]], [["a", "ar-set", "pol_7"], [], ["pol_9"]]);
  noteReading(second);
  assert.deepEqual(changed(), ["pol_7", "ar-set"]);
  assert.equal(getTracking().marks.pol_7?.into, "ar-law-7", "the number it goes by now");
  seeTracked("ar-law-7", placeOf(amended.developments));
  assert.deepEqual([changed(), getTracking().marks.pol_7?.step], [["ar-set"], "ar-law-7-s2"]);
});

test("another page brings the number up to date from everything tracked, as the privacy page says; a check that fails keeps it", async (t) => {
  const { later } = browser(t, { [KEYS.starred]: [saved("a", 30), saved("n1", 5, "item"), saved("ar-set", 900, "policy")] });
  const set = law("ar-set", [{ day: "2026-12-20", title: "合成令 9：又改了一条" }], {
    kind: "rule_set",
    title_en: "Synthetic rules",
    label: null,
    status: null,
  });
  let down = false;
  const asked: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const { pathname, searchParams } = new URL(input);
    const ids = searchParams.get("ids")!;
    asked.push(`${pathname} ${ids}`);
    if (down) return new Response("", { status: 502 });
    if (pathname === "/api/v3/policies/progress") return Response.json(lawsFrom(ids, () => set));
    return Response.json({ content_version: "1", generated_at: iso(0), items: [event("a", [2, 50])], moved: [], unavailable_ids: [] });
  });
  await checkTracked();
  assert.deepEqual(asked, ["/api/v3/stories a", "/api/v3/policies/progress ar-set"], "the saved articles are not asked about");
  assert.deepEqual(getTracking().check, { at: iso(0), changed: ["a", "ar-set"] });
  later(1);
  down = true;
  await checkTracked();
  assert.deepEqual(getTracking().check, { at: iso(-1), changed: ["a", "ar-set"] }, "a check that fails keeps it and is not repeated at once");
  // What other pages send and what the privacy page says of it change together, and the words are the owner's to settle.
  const statement = readFileSync(new URL("../../../industry/pages/privacy.md", import.meta.url), "utf8");
  assert.match(statement, /追踪着事件或法规时，打开本站其他页面也会发送它们的编号/);
});

test("the backup carries the place in each tracked event and law; coming in, the later look at one stands", (t) => {
  const { values } = browser(t, {
    [KEYS.starred]: [saved("a", 30), saved("b", 40), saved("ar-law", 50, "policy"), saved("n1", 5, "item")],
    [KEYS.tracking]: {
      version: 1,
      marks: {
        a: { at: iso(3), step: "a-f3", done: iso(3), into: "z" },
        "ar-law": { at: iso(4), step: "published" },
        n1: { at: iso(3) },
        gone: { at: iso(3) },
      },
      visit: { at: iso(3), before: null, changed: false },
      check: { at: iso(1), changed: [] },
    },
  });
  const bundle = exportBundle();
  // The privacy statement says what the file holds: how far the reader got, not which ones they were done with.
  const places = { a: { at: iso(3), step: "a-f3" }, "ar-law": { at: iso(4), step: "published" } };
  assert.deepEqual(bundle.tracking, places, "only of what is tracked, and not what one was merged into");
  values.clear();
  readAfresh();
  assert.equal(importBundle(JSON.stringify(bundle)).starredAdded, 4);
  assert.deepEqual(getTracking(), { marks: places, visit: null, check: null });

  // Another device that has looked at one since, tracks one more, and holds a place that is no place.
  const other = {
    version: 1,
    read: [],
    starred: [saved("a", 30), saved("c", 20)],
    tracking: {
      a: { at: iso(1), step: "a-f4" },
      b: { at: iso(39), step: "b-f1" },
      c: { at: iso(9), step: "c-f1" },
      d: { at: iso(1) },
      n1: { at: iso(1) },
      x: 5,
    },
  };
  seeTracked("b", { step: "b-f2" });
  assert.equal(importBundle(JSON.stringify(other)).starredAdded, 1);
  assert.deepEqual(getTracking().marks, {
    ...places,
    a: { at: iso(1), step: "a-f4" },
    b: { at: iso(0), step: "b-f2" },
    c: { at: iso(9), step: "c-f1" },
  });
  // A file from before places were kept adds its events, which start from the day they were saved.
  assert.equal(importBundle(JSON.stringify({ version: 1, read: [], starred: [saved("e", 70)] })).starredAdded, 1);
  assert.deepEqual(markOf(trackedRefs().find((ref) => ref.id === "e")!), { at: iso(70) });
  removeStar("e", "story");
  values.clear();
  readAfresh();
  assert.ok(!("tracking" in exportBundle()), "nothing tracked, nothing added to the file");
});

// ── The board ────────────────────────────────────────────────────────────────────────────────────────────────────

const TODAY = beijingDate(new Date(NOW).toISOString());
const day = (days: number, by = false) => ({ start: beijingDate(new Date(NOW + days * DAY).toISOString()), end: null, by });
const next = (what: string, days: number | null): Next => ({ what, when: days === null ? "明年春天" : `${days} 天后`, day: days === null ? null : day(days) });
type Marks = Record<string, { at: string; step?: string; done?: string }>;
const board = (things: TrackedThing[], marks: Marks = {}, refs: TrackedRef[] = things.map((e) => saved(e.id, 100))) =>
  trackedThings(refs, new Map(things.map((e) => [e.id, e])), marks, TODAY);
const seen = (e: TrackedThing, more = {}) => ({ [e.id]: { ...placeOf(e.developments), at: iso(1), ...more } });
const inLanes = (tracked: ReturnType<typeof board>) =>
  Object.fromEntries(Object.entries(lanes(tracked)).map(([lane, entries]) => [lane, entries.map(({ thing }) => thing.id)])) as Record<Lane, string[]>;

test("each event stands in one column: moved, due within thirty days, waiting, done with", () => {
  const moved = event("moved", [2, 200]),
    movedLater = event("later", [1, 200], { next: [next("复工", 12)] }),
    due = event("due", [50], { next: [next("听证", 12), next("许可到期", 400)] }),
    dueSooner = event("sooner", [60], { next: [next("复产", 0), next("听证", 12)] }),
    far = event("far", [40], { next: [next("投产", 31), next("扩产", null)] }),
    farther = event("farther", [20], { next: [next("扩产", null), next("竣工", 90)] }),
    past = event("past", [30], { next: [next("表决", -3)] }),
    done = event("done", [70], { next: [next("开标", 3)] }),
    doneMoved = event("again", [3, 70]);
  const tracked = board([moved, movedLater, due, dueSooner, past, farther, far, done, doneMoved], {
    ...seen(due),
    ...seen(dueSooner),
    ...seen(far),
    ...seen(farther),
    ...seen(past),
    ...seen(done, { done: iso(5) }),
    again: { at: iso(20), step: "again-f1", done: iso(20) },
  });
  assert.deepEqual(inLanes(tracked), {
    changed: ["later", "moved", "again"],
    soon: ["sooner", "due"],
    waiting: ["far", "farther", "past"],
    done: ["done"],
  });
  const of = (id: string) => tracked.find(({ thing }) => thing.id === id)!;
  assert.deepEqual([of("later").due?.what, of("due").due?.left, of("far").due, of("past").next], ["复工", 12, null, null]);
  assert.equal(of("far").next?.what, "投产", "too far off to count down to, still what comes next");
  assert.equal(of("again").doneAt, iso(20), "done with until it moved");
  // One that has moved is due all the same: the column of what is due says so.
  assert.deepEqual([dueAmong(lanes(tracked).changed)?.count, dueAmong(lanes(tracked).changed)?.nearest.what], [1, "复工"]);
  assert.equal(dueAmong([of("far"), of("past")]), null);
});

test("laws and sets of rules stand in the same columns as events, and are found by their number, their place and their English name", () => {
  const inDays = (days: number) => day(days).start;
  const amended = law("amended", [
      { day: inDays(-2), title: "合成令 9 改了申报期限", document: "ar-9" },
      { day: "2025-03-01", title: "公布" },
    ]),
    // An older document, checked and added only yesterday.
    added = law(
      "added",
      [
        { day: inDays(-90), title: "公布" },
        { day: "2024-05-03", title: "合成令 3：设立", had: inDays(-1) },
      ],
      { kind: "rule_set", title: "合成制度", title_en: "Synthetic regime", label: null, status: null },
    ),
    open = law("open", [{ day: inDays(-60), title: "公布征求意见稿" }], { next: [nextDay("征求意见截止", inDays(9))], status: "consultation" }),
    still = law("still", [{ day: inDays(-60), title: "公布" }]);
  const refs = [amended, added, open, still].map(({ id }) => saved(id, 24 * 30, "policy"));
  const tracked = board([amended, added, open, still, event("e", [1, 200])], {}, [...refs, saved("e", 100)]);
  assert.deepEqual(inLanes(tracked), { changed: ["e", "added", "amended"], soon: ["open"], waiting: ["still"], done: [] });
  const [entry] = board([added], {}, [refs[1]!]);
  assert.deepEqual([names(entry!.progress.steps), entry!.progress.before?.fact_id], [["added-s1"], "added-s2"], "it came late, under its own day");
  const found = (query: string) => tracked.filter((each) => matches(each, query)).map(({ thing }) => thing.id);
  assert.deepEqual(found("合成令 7/2026 申报期限"), ["amended"]);
  assert.deepEqual([found("synthetic REGIME"), found("阿根廷").length], [["added"], 4]);
});

test("saved events that have become one stand on the board once, at the reader's latest place in it", () => {
  const one = event("a", [2, 40, 70]);
  const refs = [saved("a", 100), saved("old-b", 90), saved("unread", 80)];
  const [entry, ...rest] = trackedThings(
    refs,
    new Map([
      ["a", one],
      ["old-b", one],
    ]),
    { a: { at: iso(60), step: "a-f1" }, "old-b": { at: iso(10), step: "a-f2" } },
    TODAY,
  );
  assert.equal(rest.length, 0);
  assert.deepEqual(entry!.refs, refs.slice(0, 2));
  assert.deepEqual(names(entry!.progress.steps), ["a-f3"]);
});

test("the headline says since when only where that is true of every event it counts", () => {
  const fresh = board([event("fresh", [2, 200])]),
    old = board([event("old", [30, 200])]);
  const visit = (before: string | null, changed = true) => ({ at: iso(0), before, changed });
  assert.deepEqual(headline(fresh, visit(iso(10))), { kind: "since", changed: 1, before: iso(10) });
  assert.deepEqual(headline([...fresh, ...old], visit(iso(10))), { kind: "unseen", changed: 2 }, "one of them had moved before that already");
  // Reported before the last visit, but the site had it only after: the reader could not have seen it then.
  const late = board([event("late", [30, 200], { had: { 2: 4 } })]);
  assert.deepEqual(headline(late, visit(iso(10))), { kind: "since", changed: 1, before: iso(10) });
  assert.deepEqual(headline(fresh, visit(null)), { kind: "first", changed: 1 });
  assert.deepEqual(headline([], visit(iso(10))), { kind: "seen" }, "all of it looked at during this visit");
  assert.deepEqual(headline([], visit(iso(10), false)), { kind: "since", changed: 0, before: iso(10) });
  assert.deepEqual(headline([], null), { kind: "first", changed: 0 });
});

test("an event is found by its title, its steps or what comes next, by every word typed", () => {
  const [entry] = board([event("a", [2, 40], { title: "合成铜矿 Los Bronces 停产", next: [next("环境法院听证", 12)] })]);
  for (const query of ["los BRONCES", "合成铜矿", "进展1", "听证", "停产 听证", "ＬＯＳ"]) assert.ok(matches(entry!, query), query);
  for (const query of ["锂矿", "停产 锂矿"]) assert.ok(!matches(entry!, query), query);
});
