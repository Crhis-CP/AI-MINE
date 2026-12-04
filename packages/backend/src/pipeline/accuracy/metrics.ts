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
  /**
   * Whether every article of the stratum was looked at. Left out, a stratum is whole when judged equals population;
   * `measure` sets it from the cases actually seen, because a population shrunk by the clear share can round down to
   * the judged count without the stratum having been looked at in full (Codex review of #640).
   */
  census?: boolean;
}

/** The standard normal quantile (Acklam's rational approximation, relative error under 1.2e-9). */
export function normalQuantile(p: number): number {
  if (!(p > 0 && p < 1)) throw new RangeError("normalQuantile: p must be between 0 and 1");
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const tail = (q: number) =>
    (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) / ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  if (p < 0.02425) return tail(Math.sqrt(-2 * Math.log(p)));
  if (p > 1 - 0.02425) return -tail(Math.sqrt(-2 * Math.log(1 - p)));
  const q = p - 0.5;
  const r = q * q;
  return (
    ((((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q) / (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1)
  );
}

/**
 * The error rate of the whole population from a stratified sample (strata drawn at different rates, e.g. every
 * disagreement judged and a sample of the agreements). A stratum judged in full adds its errors exactly. Each sampled
 * stratum gets its own Wilson bound, and the bounds are added up by population; with m sampled strata each bound is
 * taken at 1 - 5%/m (Bonferroni), so the whole bound holds at 95% however the errors hide among the strata. Errors
 * known in a stratum judged in full never stand in for the uncertainty of a sampled one (Codex review of #640).
 * A stratum with articles but none judged makes the estimate unusable: the result says so.
 */
export function stratifiedRate(strata: readonly Stratum[]): Interval & { sampledStrata: number; unjudged: string[] } {
  const total = strata.reduce((sum, s) => sum + s.population, 0);
  const unjudged = strata.filter((s) => s.population > 0 && s.judged === 0).map((s) => s.name);
  if (total === 0 || unjudged.length) return { rate: 0, lower: 0, upper: 1, sampledStrata: 0, unjudged };
  for (const s of strata) {
    if (s.errors < 0 || s.errors > s.judged || s.judged > s.population) throw new RangeError(`stratum ${s.name}: need 0 <= errors <= judged <= population`);
  }
  const live = strata.filter((s) => s.population > 0);
  const whole = (s: Stratum) => s.census ?? s.judged === s.population;
  const sampled = live.filter((s) => !whole(s));
  const z = sampled.length > 1 ? normalQuantile(1 - (1 - CONFIDENCE) / sampled.length) : Z_ONE_SIDED_95;
  let rate = 0;
  let lower = 0;
  let upper = 0;
  for (const s of live) {
    const weight = s.population / total;
    const own = s.errors / s.judged;
    rate += weight * own;
    if (whole(s)) {
      lower += weight * own;
      upper += weight * own;
    } else {
      const bounds = wilson(s.errors, s.judged, z);
      lower += weight * bounds.lower;
      upper += weight * bounds.upper;
    }
  }
  return { rate, lower: Math.min(lower, rate), upper: Math.min(1, Math.max(upper, rate)), sampledStrata: sampled.length, unjudged };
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
    // Looked at in full only when every article was seen. Otherwise the clear articles it stands for are estimated from
    // the clear share, rounded up so the sampled stratum keeps at least one unseen article and its uncertainty; a stratum
    // with articles but not one clear case stays whole and unjudged: "either" cases can never make a stratum vanish.
    const census = seen >= population;
    const stands = census ? row.judged : row.judged ? Math.max(row.judged + 1, Math.ceil(population * clearShare)) : population;
    return { name, population: stands, judged: row.judged, errors: row.errors, census };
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
