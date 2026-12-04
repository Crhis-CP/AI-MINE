// How accurate the screening and the 精选 are, as numbers with an honest margin (TASK-0786, Owner 2026-12-04: error at
// most 2%, never above 5%). Pure arithmetic on judged samples; it reads and writes nothing.
//
// The five measures (docs/05-quality/selection-handbook.md says what counts as an error for each):
//   E0 published without analysis   every public article, no sample: must be 0
//   E1 prefilter false block        sample of blocked articles
//   E2 noise in 全部                 sample of articles readers can see in 全部
//   E3 精选 false select              sample of featured events
//   E4 精选 miss                      sample of unfeatured events with an article scored 45 or more
// A sample case is judged by two independent judges against the handbook. When they agree the case is "clear" and the
// system is wrong if it decided otherwise; when they disagree the case is "either": never an error, counted apart.

/** The one-sided confidence the targets are claimed at. */
export const CONFIDENCE = 0.95;
/** z for a one-sided 95% bound. */
const Z_ONE_SIDED_95 = 1.6448536269514722;

export interface Interval {
  rate: number;
  lower: number;
  upper: number;
}

/**
 * Wilson score interval for k errors in n judged cases, one-sided at 95% on each end. Unlike the plain k/n ± z·se it
 * stays inside [0, 1] and gives a real upper bound when no error was seen (3 in 150 → about 0.039, not 0.02).
 */
export function wilson(k: number, n: number, z = Z_ONE_SIDED_95): Interval {
  if (!Number.isInteger(k) || !Number.isInteger(n) || k < 0 || n < 0 || k > n) throw new RangeError(`wilson: need 0 <= k <= n integers (k=${k}, n=${n})`);
  if (n === 0) return { rate: 0, lower: 0, upper: 1 };
  const p = k / n;
  const z2 = z * z;
  const centre = p + z2 / (2 * n);
  const spread = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  const scale = 1 + z2 / n;
  return { rate: p, lower: Math.max(0, (centre - spread) / scale), upper: Math.min(1, (centre + spread) / scale) };
}

/** One stratum of a stratified sample: how many articles it holds in all, how many were judged, how many were wrong. */
export interface Stratum {
  name: string;
  population: number;
  judged: number;
  errors: number;
}

/**
 * The error rate of the whole population from a stratified sample (strata drawn at different rates, e.g. many cases
 * near the line and few far from it), with a Wilson interval on the Kish effective sample size. Each stratum's rate
 * for the variance is shrunk by half a case (k + 0.5) / (n + 1), so a stratum with no error seen still adds the
 * uncertainty it really has. A stratum with articles but none judged makes the estimate unusable: the result says so.
 */
export function stratifiedRate(strata: readonly Stratum[]): Interval & { effectiveN: number; unjudged: string[] } {
  const total = strata.reduce((sum, s) => sum + s.population, 0);
  const unjudged = strata.filter((s) => s.population > 0 && s.judged === 0).map((s) => s.name);
  if (total === 0 || unjudged.length) return { rate: 0, lower: 0, upper: 1, effectiveN: 0, unjudged };
  let rate = 0;
  let pooled = 0;
  let variance = 0;
  for (const s of strata) {
    if (s.population === 0) continue;
    if (s.errors < 0 || s.errors > s.judged || s.judged > s.population) throw new RangeError(`stratum ${s.name}: need 0 <= errors <= judged <= population`);
    const weight = s.population / total;
    rate += weight * (s.errors / s.judged);
    const shrunk = (s.errors + 0.5) / (s.judged + 1);
    pooled += weight * shrunk;
    // Finite population correction: a stratum judged in full has no sampling error.
    const fpc = s.population > 1 ? (s.population - s.judged) / (s.population - 1) : 0;
    variance += weight * weight * ((shrunk * (1 - shrunk)) / s.judged) * fpc;
  }
  // Kish effective n, with the same shrunk rate on both sides so one sampled stratum reduces to plain Wilson on n.
  const effectiveN = variance > 0 ? Math.min(total, Math.max(1, (pooled * (1 - pooled)) / variance)) : total;
  const n = Math.max(1, Math.round(effectiveN));
  const k = Math.min(n, Math.round(rate * n));
  const bounds = wilson(k, n);
  return { rate, lower: Math.min(bounds.lower, rate), upper: Math.max(bounds.upper, rate), effectiveN, unjudged };
}

/** Met, not met, or not enough judged cases yet to tell. */
export type Verdict = "met" | "not_met" | "too_few";

/** The fewest clear cases a month that may back a "met" (selection handbook section 5); "either" cases never count. */
export const MIN_CLEAR_CASES = 300;

/**
 * A measure meets its target when the upper bound is at or below it, and misses it when even the lower bound is above
 * it; in between there are too few judged cases to tell, which is never reported as met.
 */
export function verdict(interval: Interval, target: number): Verdict {
  if (interval.upper <= target) return "met";
  if (interval.lower > target) return "not_met";
  return "too_few";
}

/** The fewest judged cases that can show a rate at or below `target` if `allowed` errors turn up among them. */
export function casesNeeded(target: number, allowed = 0): number {
  if (!(target > 0 && target < 1)) throw new RangeError("casesNeeded: target must be between 0 and 1");
  for (let n = Math.max(1, allowed); n <= 1_000_000; n++) if (wilson(allowed, n).upper <= target) return n;
  throw new RangeError("casesNeeded: more than a million cases");
}

/** One judged sample case: the system's decision and the two judges' answers to the same yes/no question. */
export interface JudgedCase {
  stratum: string;
  system: boolean;
  judges: readonly [boolean, boolean];
}

/** Counts per stratum: clear cases judged, errors among them, and "either" cases (judges disagree) kept apart. */
export function tallyCases(cases: readonly JudgedCase[]): Map<string, { judged: number; errors: number; either: number }> {
  const out = new Map<string, { judged: number; errors: number; either: number }>();
  for (const c of cases) {
    const row = out.get(c.stratum) ?? { judged: 0, errors: 0, either: 0 };
    if (c.judges[0] !== c.judges[1]) row.either++;
    else {
      row.judged++;
      if (c.system !== c.judges[0]) row.errors++;
    }
    out.set(c.stratum, row);
  }
  return out;
}

/**
 * The measure for one error kind from its judged cases and the population of each stratum. "Either" cases are left out
 * of both the errors and the judged count, and the population each stratum stands for shrinks with them, so a stratum
 * full of hard calls neither hides errors nor manufactures them. Its share is reported beside the rate.
 */
export function measure(cases: readonly JudgedCase[], populations: Readonly<Record<string, number>>, target: number) {
  const tally = tallyCases(cases);
  const strata: Stratum[] = Object.entries(populations).map(([name, population]) => {
    const row = tally.get(name) ?? { judged: 0, errors: 0, either: 0 };
    const seen = row.judged + row.either;
    const clearShare = seen ? row.judged / seen : 1;
    // A stratum with articles but not one clear case stays whole, so it is reported unjudged: "either" cases can never
    // make a stratum vanish from the estimate.
    const stands = row.judged ? Math.max(row.judged, Math.round(population * clearShare)) : population;
    return { name, population: stands, judged: row.judged, errors: row.errors };
  });
  const unknown = [...tally.keys()].filter((name) => !(name in populations));
  if (unknown.length) throw new RangeError(`cases name strata without a population: ${unknown.join(", ")}`);
  const interval = stratifiedRate(strata);
  const either = [...tally.values()].reduce((sum, row) => sum + row.either, 0);
  const clear = strata.reduce((sum, s) => sum + s.judged, 0);
  const result = interval.unjudged.length ? ("too_few" as const) : verdict(interval, target);
  // Too few clear cases never back a "met", however clean they are; a clear miss stays a miss.
  return { ...interval, verdict: result === "met" && clear < MIN_CLEAR_CASES ? ("too_few" as const) : result, either, clear, cases: cases.length, strata };
}
