// The accuracy arithmetic (TASK-0786, packages/backend/src/pipeline/accuracy/metrics.ts): Wilson bounds, the stratified
// estimate, the met / not met / too few verdict, the cases a target needs, and "either" cases kept out of the errors.
import assert from "node:assert/strict";
import { test } from "node:test";
import { casesNeeded, measure, normalQuantile, stratifiedRate, verdict, wilson, type JudgedCase } from "../packages/backend/src/pipeline/accuracy/metrics.ts";

const near = (actual: number, expected: number, digits = 4) => assert.equal(actual.toFixed(digits), expected.toFixed(digits));

test("wilson gives a real upper bound when no error was seen, and stays inside 0..1", () => {
  near(wilson(0, 150).upper, 0.0177);
  near(wilson(2, 300).upper, 0.0199);
  near(wilson(5, 500).upper, 0.0204);
  assert.equal(wilson(0, 0).upper, 1);
  assert.equal(wilson(10, 10).upper, 1);
  assert.ok(wilson(10, 10).lower > 0.7);
  assert.throws(() => wilson(3, 2), RangeError);
  assert.throws(() => wilson(-1, 2), RangeError);
});

test("the target needs at least 300 cases with at most 2 errors to be claimed", () => {
  assert.equal(casesNeeded(0.02, 0), 133);
  assert.ok(casesNeeded(0.02, 2) <= 300);
  assert.ok(casesNeeded(0.02, 2) > 290);
  assert.equal(verdict(wilson(2, 300), 0.02), "met");
  assert.equal(verdict(wilson(3, 300), 0.02), "too_few");
  assert.equal(verdict(wilson(30, 300), 0.02), "not_met");
  // Never "met" on a handful of clean cases.
  assert.equal(verdict(wilson(0, 20), 0.02), "too_few");
});

test("fewer than 300 clear cases never back a met, even with no error and a bound under the target", () => {
  const clean = Array.from({ length: 150 }, () => ({ stratum: "all", system: false, judges: [false, false] as const }));
  const m = measure(clean, { all: 100_000 }, 0.02);
  assert.ok(m.upper < 0.02, `upper ${m.upper}`);
  assert.equal(m.verdict, "too_few");
  // A clear miss is still reported as a miss on few cases.
  const bad = Array.from({ length: 50 }, (_, i) => ({ stratum: "all", system: i < 10, judges: [false, false] as const }));
  assert.equal(measure(bad, { all: 100_000 }, 0.02).verdict, "not_met");
});

test("a stratified sample is reweighted to the population, so oversampling the hard stratum does not inflate the rate", () => {
  // 100 hard cases near the line (10 wrong) and 100 easy ones (none wrong), but easy articles are 90% of the population.
  const r = stratifiedRate([
    { name: "near", population: 1_000, judged: 100, errors: 10 },
    { name: "far", population: 9_000, judged: 100, errors: 0 },
  ]);
  near(r.rate, 0.01);
  // Two sampled strata: rates and clear counts each bounded at 1 - 5%/6 (Bonferroni), the worst weighting taken.
  assert.ok(r.upper > r.rate && r.upper < 0.08, `upper ${r.upper}`);
  assert.deepEqual(r.unjudged, []);
});

test("a stratum with articles but no judged case makes the estimate unusable, never optimistic", () => {
  const r = stratifiedRate([
    { name: "near", population: 1_000, judged: 300, errors: 0 },
    { name: "far", population: 9_000, judged: 0, errors: 0 },
  ]);
  assert.deepEqual(r.unjudged, ["far"]);
  assert.equal(r.upper, 1);
});

test("a large stratum with only 'either' cases stays unjudged instead of dropping out", () => {
  const cases: JudgedCase[] = [
    ...Array.from({ length: 300 }, () => ({ stratum: "near", system: false, judges: [false, false] as const })),
    { stratum: "far", system: false, judges: [true, false] },
  ];
  const m = measure(cases, { near: 300, far: 100_000 }, 0.02);
  assert.deepEqual(m.unjudged, ["far"]);
  assert.equal(m.verdict, "too_few");
});

test("the bound decides, not a fixed error count: 500 clear cases may carry 4 errors, 300 only 2", () => {
  const run = (n: number, errors: number) =>
    measure(
      Array.from({ length: n }, (_, i) => ({ stratum: "all", system: i < errors, judges: [false, false] as const })),
      { all: 100_000 },
      0.02,
    ).verdict;
  assert.equal(run(300, 2), "met");
  assert.equal(run(300, 3), "too_few");
  assert.equal(run(500, 4), "met");
  assert.equal(run(500, 5), "too_few");
});

test("known errors in a stratum judged in full never shrink the margin of a sampled one (Codex review of #640)", () => {
  // 100 disagreements judged in full with 50 false blocks, and 300 of 9,900 agreements sampled with none: the sampled
  // stratum alone may hide 0.89% x 9,900 errors, so the whole bound must stay above 1%.
  const r = stratifiedRate([
    { name: "disagree", population: 100, judged: 100, errors: 50 },
    { name: "agree", population: 9_900, judged: 300, errors: 0 },
  ]);
  near(r.rate, 0.005);
  assert.ok(r.upper > 0.0135 && r.upper < 0.025, `upper ${r.upper}`);
  assert.equal(verdict(r, 0.01), "too_few");
  assert.equal(r.sampledStrata, 1);
});

test("a sampled stratum whose clear share rounds down to the judged count is still sampled (Codex review of #640)", () => {
  // 300 disagreements judged in full with 3 errors; 300 of 400 agreements looked at: 1 clear and right, 299 either.
  const cases: JudgedCase[] = [
    ...Array.from({ length: 300 }, (_, i) => ({ stratum: "disagree", system: i < 3, judges: [false, false] as const })),
    { stratum: "agree", system: true, judges: [true, true] },
    ...Array.from({ length: 299 }, () => ({ stratum: "agree", system: true, judges: [true, false] as const })),
  ];
  const m = measure(cases, { disagree: 300, agree: 400 }, 0.01);
  assert.equal(m.sampledStrata, 1);
  assert.ok(m.upper > 0.0132, `upper ${m.upper}`);
  assert.notEqual(m.verdict, "met");
});

test("how many clear articles a sampled stratum holds is uncertain too (Codex review of #640)", () => {
  // 700 judged in full, all right; 300 of 400 looked at: 5 clear and wrong, 295 either. The 400 may hold 8 clear errors,
  // and then the true rate is 8/708 = 1.13%: the bound must not fall under 1%.
  const cases: JudgedCase[] = [
    ...Array.from({ length: 700 }, () => ({ stratum: "disagree", system: false, judges: [false, false] as const })),
    ...Array.from({ length: 5 }, () => ({ stratum: "agree", system: true, judges: [false, false] as const })),
    ...Array.from({ length: 295 }, () => ({ stratum: "agree", system: true, judges: [true, false] as const })),
  ];
  const m = measure(cases, { disagree: 700, agree: 400 }, 0.01);
  assert.ok(m.upper > 0.0113, `upper ${m.upper}`);
  assert.notEqual(m.verdict, "met");
});

test("a stratum judged in full and all 'either' holds no clear article and changes nothing", () => {
  const clean = Array.from({ length: 300 }, () => ({ stratum: "main", system: false, judges: [false, false] as const }));
  const hard = Array.from({ length: 20 }, () => ({ stratum: "hard", system: true, judges: [true, false] as const }));
  const alone = measure(clean, { main: 300 }, 0.02);
  const withHard = measure([...clean, ...hard], { main: 300, hard: 20 }, 0.02);
  assert.deepEqual(withHard.unjudged, []);
  assert.equal(withHard.upper, alone.upper);
  assert.equal(withHard.either, 20);
});

test("the normal quantile matches known values", () => {
  near(normalQuantile(0.95), 1.6449);
  near(normalQuantile(0.975), 1.96);
  near(normalQuantile(0.99), 2.3263);
  near(normalQuantile(0.01), -2.3263);
});

test("a stratum judged in full has no sampling error", () => {
  const r = stratifiedRate([{ name: "all", population: 40, judged: 40, errors: 0 }]);
  assert.equal(r.rate, 0);
  assert.ok(r.upper < 0.07, `upper ${r.upper}`);
});

test("cases the two judges disagree on are 'either': never errors, counted apart", () => {
  const cases: JudgedCase[] = [
    ...Array.from({ length: 298 }, () => ({ stratum: "featured", system: true, judges: [true, true] as const })),
    { stratum: "featured", system: true, judges: [false, false] },
    { stratum: "featured", system: true, judges: [true, false] },
    { stratum: "featured", system: true, judges: [false, true] },
  ];
  const m = measure(cases, { featured: 301 }, 0.02);
  assert.equal(m.either, 2);
  assert.equal(m.strata[0]!.judged, 299);
  assert.equal(m.strata[0]!.errors, 1);
  // 299 clear cases: the two "either" cases never make up the 300 a "met" needs.
  assert.equal(m.clear, 299);
  assert.equal(m.verdict, "too_few");
  const full = measure([...cases, { stratum: "featured", system: true, judges: [true, true] }], { featured: 302 }, 0.02);
  assert.equal(full.clear, 300);
  assert.equal(full.verdict, "met");
  assert.throws(() => measure([{ stratum: "other", system: true, judges: [true, true] }], { featured: 10 }, 0.02), RangeError);
});
