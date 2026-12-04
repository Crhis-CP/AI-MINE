// The weekly accuracy sample (TASK-0787): draws, read-only, the cases two judges answer against
// docs/05-quality/selection-handbook.md for the four sampled error kinds, stratum by stratum, with each stratum's size,
// so packages/backend/src/pipeline/accuracy/metrics.ts can turn their answers into error rates with honest bounds.
//   E1 prefilter false block   articles whose latest model prefilter verdict in the window is BLOCK
//   E2 noise in 全部            articles first shown in 全部 in the window (the list's own conditions)
//   E3 精选 false select         events whose first pick ever was released in the window
//   E4 精选 miss                 events never picked before the window's end whose first report scored 45 or more
//                              was first shown in it
// An event counts in one week only (see readUnits).
// Every case carries `system_answer`: the system's own answer to the handbook question the judges answer for that
// kind (E1, E2: "should this article be in 全部?"; E3, E4: "should this event be featured?").
// It writes no row, calls no model, and reads one read-only REPEATABLE READ snapshot. The cases hold titles of articles never
// published and the model's reasons: internal material for the private evaluation repository, never a public page.
//   docker compose exec -T api node scripts/accuracy-sample.ts [--n 80] [--out <dir>]
// Always the last whole Beijing week, read as the database stands at the run (a runtime snapshot); drawn once.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { closeDb, initializeDb, type Sql, sql, type Tx } from "@amp/backend/db";
import { browseFloorCondition, listedCondition } from "../packages/backend/src/publication/items.ts";

export type Metric = "E1" | "E2" | "E3" | "E4";
export const METRICS: Metric[] = ["E1", "E2", "E3", "E4"];

/** One article as the judges see it: where it came from, its title and opening, and the link to the original. */
export interface CaseArticle {
  article_id: string;
  source: string;
  title: string;
  excerpt: string | null;
  url: string;
  score: number | null;
}

/** A unit the sample may draw: an article (E1, E2) or an event with its articles (E3, E4). */
export interface Unit {
  id: string;
  stratum: string;
  system_answer: boolean;
  system_reason: string | null;
  articles: CaseArticle[];
}

export interface SampleCase extends Unit {
  case: string;
  metric: Metric;
  population: number;
}

export interface MetricSample {
  metric: Metric;
  strata: { name: string; population: number; drawn: number }[];
  cases: SampleCase[];
}

/** Cases per metric each week when nothing else is asked; four weeks give the 300 clear cases a month needs. */
export const DEFAULT_CASES = 80;
/** Articles shown per event: the judges answer for the event, so the strongest few reports are enough. */
const EVENT_ARTICLES = 5;

/**
 * The start of the current week in Beijing (Monday 00:00 UTC+8): the default end of the window, so the default run
 * samples the last whole week and every run in the same week reads the same window.
 */
export function weekStart(now: Date): Date {
  const beijing = new Date(now.getTime() + 8 * 3_600_000);
  const sinceMonday = (beijing.getUTCDay() + 6) % 7;
  const monday = Date.UTC(beijing.getUTCFullYear(), beijing.getUTCMonth(), beijing.getUTCDate() - sinceMonday);
  return new Date(monday - 8 * 3_600_000);
}

/** The ISO week the window ends in, as 2026W49: the sample's name in the evaluation repository. */
export function isoWeek(at: Date): string {
  const day = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
  const weekday = day.getUTCDay() || 7;
  day.setUTCDate(day.getUTCDate() + 4 - weekday);
  const yearStart = new Date(Date.UTC(day.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((day.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${day.getUTCFullYear()}W${String(week).padStart(2, "0")}`;
}

/**
 * The draw, pure: within each stratum the units ordered by a hash of the week and their id, the first ones taken.
 * The same week always gives the same cases, nobody can steer which ones, and every unit of a stratum is equally
 * likely; the cases ask for are shared out over the strata in proportion to their size, at least one each.
 */
export function drawSample(metric: Metric, units: readonly Unit[], cases: number, week: string): MetricSample {
  const byStratum = new Map<string, Unit[]>();
  for (const unit of units) byStratum.set(unit.stratum, [...(byStratum.get(unit.stratum) ?? []), unit]);
  const names = [...byStratum.keys()].sort();
  const shares = allocate(
    names.map((name) => byStratum.get(name)!.length),
    cases,
  );
  const strata: MetricSample["strata"] = [];
  const drawn: SampleCase[] = [];
  for (const [index, name] of names.entries()) {
    const members = byStratum.get(name)!;
    const want = shares[index]!;
    const key = (id: string) => createHash("sha256").update(`${week}:${metric}:${id}`).digest("hex");
    const picked = members
      .map((unit) => ({ unit, key: key(unit.id) }))
      .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .slice(0, want);
    strata.push({ name, population: members.length, drawn: picked.length });
    for (const { unit } of picked) drawn.push({ ...unit, case: "", metric, population: members.length });
  }
  drawn.sort((a, b) => (a.stratum === b.stratum ? (a.id < b.id ? -1 : 1) : a.stratum < b.stratum ? -1 : 1));
  drawn.forEach((c, i) => {
    c.case = `${metric}-${week}-${String(i + 1).padStart(4, "0")}`;
  });
  return { metric, strata, cases: drawn };
}

/**
 * Cases per stratum: in proportion to size by largest remainder, every stratum with units at least one (a stratum with
 * none judged makes the estimate unusable), none more than it holds. The total is exactly `cases`, except that it is
 * never more than all the units and never fewer than the strata with units: asked for fewer cases than there are
 * strata, each stratum still gets one.
 */
export function allocate(sizes: readonly number[], cases: number): number[] {
  const total = sizes.reduce((sum, n) => sum + n, 0);
  const filled = sizes.filter((n) => n > 0).length;
  const target = Math.min(total, Math.max(cases, filled));
  const quota = sizes.map((n) => (total ? (target * n) / total : 0));
  const out = sizes.map((n, i) => (n === 0 ? 0 : Math.min(n, Math.max(1, Math.floor(quota[i]!)))));
  let sum = out.reduce((a, b) => a + b, 0);
  while (sum < target) {
    let best = -1;
    for (let i = 0; i < sizes.length; i++) if (out[i]! < sizes[i]! && (best < 0 || quota[i]! - out[i]! > quota[best]! - out[best]!)) best = i;
    out[best]!++;
    sum++;
  }
  while (sum > target) {
    let best = -1;
    for (let i = 0; i < sizes.length; i++) if (out[i]! > 1 && (best < 0 || quota[i]! - out[i]! < quota[best]! - out[best]!)) best = i;
    out[best]!--;
    sum--;
  }
  return out;
}

export interface ArticleRow {
  id: string;
  stratum: string;
  reason: string | null;
  source: string;
  title: string;
  excerpt: string | null;
  url: string;
  score: string | null;
}

const article = (r: ArticleRow): CaseArticle => ({
  article_id: r.id,
  source: r.source,
  title: r.title,
  excerpt: r.excerpt,
  url: r.url,
  score: r.score === null ? null : Number(r.score),
});

/** Units of one article each. */
function articleUnits(rows: ArticleRow[], answer: boolean): Unit[] {
  return rows.map((r) => ({ id: r.id, stratum: r.stratum, system_answer: answer, system_reason: r.reason, articles: [article(r)] }));
}

/** Units of one event each, its strongest reports first. Articles outside any event stand as an event of their own. */
export function eventUnits(rows: (ArticleRow & { event: string })[], answer: boolean, stratum: (articles: CaseArticle[]) => string): Unit[] {
  const events = new Map<string, ArticleRow[]>();
  for (const r of rows) events.set(r.event, [...(events.get(r.event) ?? []), r]);
  const strongest = (a: ArticleRow, b: ArticleRow) =>
    (b.score === null ? -1 : Number(b.score)) - (a.score === null ? -1 : Number(a.score)) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return [...events].map(([event, members]) => {
    // The order and the reason come from the reports themselves, never from the order the database returned them in:
    // the reason shown is the one of the first report the judges see.
    const sorted = [...members].sort(strongest);
    const articles = sorted.map(article);
    return { id: event, stratum: stratum(articles), system_answer: answer, system_reason: sorted[0]!.reason, articles: articles.slice(0, EVENT_ARTICLES) };
  });
}

/** E4 looks at events with a report scored this much or more (the handbook's near-miss line). */
const NEAR_MISS_SCORE = 45;
const missStratum = (articles: CaseArticle[]) => ((articles[0]?.score ?? 0) >= 55 ? "score-55-up" : "score-45-55");

/**
 * Runs `read` on one snapshot PostgreSQL refuses to write in: REPEATABLE READ, so every query sees the database as it
 * was at the first one and the four kinds can never disagree about a pick or a withdrawal made in between.
 */
function readSnapshot<T>(db: Sql, read: (tx: Tx) => Promise<T>): Promise<T> {
  return db.begin("isolation level repeatable read read only", async (tx) => {
    await tx`SET LOCAL statement_timeout = '120s'`;
    await tx`SET LOCAL lock_timeout = '2s'`;
    await tx`SET LOCAL idle_in_transaction_session_timeout = '60s'`;
    const [mode] = await tx<{ read_only: string; isolation: string }[]>`
      SELECT current_setting('transaction_read_only') AS read_only, current_setting('transaction_isolation') AS isolation`;
    if (mode?.read_only !== "on" || mode.isolation !== "repeatable read") throw new Error("accuracy sample: not a read-only snapshot; nothing read");
    return read(tx);
  }) as Promise<T>;
}

export type Units = Record<Metric, Unit[]> & {
  /** Articles in 全部 whose first public time was never observed (rows from before it was recorded): no week holds them. */
  unobserved: number;
};

/**
 * Reads every unit of the four kinds whose week is [since, until), as readers can see them at `at` (the run), on one
 * snapshot. A week holds what happened in it, not what the articles are dated: E2 by when an article was first shown in
 * 全部 (`first_public_at`), E3 by when a pick was first released (`first_selected_at`), E4 by when a report scored 45
 * or more was first shown, E1 by the prefilter verdict.
 * An article archived on Sunday whose pick is released on Monday is a pick of Monday's week. Rows from before first
 * public times were recorded have none and belong to no week; they are counted, not guessed.
 */
export async function readUnits(db: Sql, since: Date, until: Date, at: Date = until, counted: ReadonlySet<string> = new Set()): Promise<Units> {
  return readSnapshot(db, async (tx: Tx) => {
    // E1: the latest judgement in the window of each article, still about the article as stored, answered BLOCK.
    const blocked = await tx<ArticleRow[]>`
      SELECT j.article_id AS id, 'blocked' AS stratum, j.reason, s.name AS source, ar.title, coalesce(ar.excerpt, left(ar.body_text, 400)) AS excerpt,
        ar.url, NULL::text AS score
      FROM (
        SELECT DISTINCT ON (a.article_id) a.article_id, a.input_revision, a.output->'prefilter'->>'label' AS label, a.output->'prefilter'->>'reason' AS reason
        FROM analyses a
        WHERE a.created_at >= ${since} AND a.created_at < ${until} AND jsonb_typeof(a.output->'prefilter') = 'object'
        ORDER BY a.article_id, a.input_revision DESC, a.id DESC
      ) j
      JOIN articles ar ON ar.id = j.article_id AND ar.revision = j.input_revision
      JOIN sources s ON s.id = ar.source_id
      WHERE j.label = 'BLOCK'`;
    // A runtime snapshot: drawn once, right after its week ends, from the database as it is then. What readers see
    // (visibility, eligibility, picks and their release gate, the browse floor, scores) is what readers see at the run,
    // through the readers' own conditions (publication/timeline.ts scope "all") taken at `at`; what they saw at the
    // week's end cannot be rebuilt, so it is not guessed. History only says which week a thing belongs to, from two
    // clocks a row keeps for good: `first_public_at` (first shown in 全部) and `first_selected_at` (first pick released,
    // kept even if the pick is taken back). This is why a week is never drawn again later (see main).
    const shown = sql`${listedCondition(at)} AND p.eligible ${browseFloorCondition(true)} AND p.first_public_at < ${until}`;
    // E2: what an unsearched 全部 shows (publication/groups.ts scope "all", the browse floor included), first shown in
    // the window.
    const pool = await tx<ArticleRow[]>`
      SELECT p.article_id AS id, 'pool' AS stratum, p.reason, s.name AS source, coalesce(p.original_title, p.title) AS title,
        coalesce(p.summary, p.source_excerpt) AS excerpt, p.url, p.score::text AS score
      FROM publications p JOIN sources s ON s.id = p.source_id
      WHERE ${shown} AND p.first_public_at >= ${since}`;
    const [{ unobserved } = { unobserved: 0 }] = await tx<{ unobserved: number }[]>`
      SELECT count(*)::int AS unobserved FROM publications p
      WHERE p.visibility = 'public' AND p.eligible AND NOT p.first_publication_observed AND p.timeline_at >= ${since} AND p.timeline_at < ${until}`;
    // E3 and E4 count each event in one week only. E3: the week its first pick ever was released, by any report of the
    // event, including one taken back or no longer eligible since. E4: never picked before `until`, and the week its
    // first report scored 45 or more was shown in 全部 (such a report is above the browse floor), by any report of the
    // event, including one withdrawn since: an event is a candidate miss once, in that week. Scores can be revised, so
    // an event already in an earlier week's E4 (`counted`, from the files earlier runs left) never counts again. The judges see only the
    // reports readers can browse now, so a withdrawal or a lost eligibility still hides an article from them, and an
    // event with no report scored 45 or more left to show them is not drawn. An event with a report from before first
    // public times were recorded began before any week the sample knows, and is left out.
    const touched = await tx<{ story_id: string | null; article_id: string }[]>`
      SELECT DISTINCT p.story_id::text, p.article_id FROM publications p
      WHERE (p.first_public_at >= ${since} AND p.first_public_at < ${until}) OR (p.first_selected_at >= ${since} AND p.first_selected_at < ${until})`;
    const stories = [...new Set(touched.filter((t) => t.story_id !== null).map((t) => t.story_id!))];
    const lone = touched.filter((t) => t.story_id === null).map((t) => t.article_id);
    type Member = ArticleRow & { event: string; visible: boolean; observed: boolean; first_public_at: Date | null; first_selected_at: Date | null };
    const members: Member[] = await tx<Member[]>`
      SELECT p.article_id AS id, '' AS stratum, p.reason, s.name AS source, coalesce(p.original_title, p.title) AS title,
        coalesce(p.summary, p.source_excerpt) AS excerpt, p.url, p.score::text AS score,
        coalesce('story-' || p.story_id::text, 'article-' || p.article_id) AS event,
        coalesce(${shown}, false) AS visible, p.first_publication_observed AS observed, p.first_public_at, p.first_selected_at
      FROM publications p JOIN sources s ON s.id = p.source_id
      WHERE p.story_id = ANY(${stories}::bigint[]) OR (p.story_id IS NULL AND p.article_id = ANY(${lone}::text[]))`;
    const events = new Map<string, Member[]>();
    for (const m of members) events.set(m.event, [...(events.get(m.event) ?? []), m]);
    const inWeek = (at: Date | undefined) => !!at && at >= since && at < until;
    const earliest = (dates: (Date | null)[]) => dates.filter((d): d is Date => d !== null).sort((a, b) => a.getTime() - b.getTime())[0];
    const nearScore = (m: Member) => m.score !== null && Number(m.score) >= NEAR_MISS_SCORE;
    const picked: Member[] = [];
    const nearMiss: Member[] = [];
    for (const group of events.values()) {
      if (group.some((m) => !m.observed)) continue;
      const visible = group.filter((m) => m.visible);
      const firstPick = earliest(group.map((m) => m.first_selected_at));
      if (firstPick && firstPick < until) {
        if (inWeek(firstPick)) picked.push(...visible);
      } else if (!counted.has(group[0]!.event) && inWeek(earliest(group.filter(nearScore).map((m) => m.first_public_at))) && visible.some(nearScore)) {
        nearMiss.push(...visible);
      }
    }
    return {
      E1: articleUnits(blocked, false),
      E2: articleUnits(pool, true),
      E3: eventUnits(picked, true, () => "featured"),
      E4: eventUnits(nearMiss, false, missStratum),
      unobserved,
    };
  });
}

/**
 * Publishes a week's files all at once or not at all: written into a fresh directory beside `dir`, then renamed onto
 * it, which the file system does atomically and refuses when `dir` already holds a sample. So a run stopped half way
 * leaves no partial week (only a `.partial-*` directory, ignored and safe to delete) and the next run draws it whole;
 * a week drawn whole is never replaced, since its case numbers are what the judges' answers point at; and of two runs
 * at once exactly one publishes.
 */
export function publishWeek(dir: string, files: Record<string, string>): void {
  const taken = () => new Error(`accuracy sample: ${dir} exists; a week is drawn once (move it away to draw again)`);
  if (existsSync(dir)) throw taken();
  mkdirSync(path.dirname(dir), { recursive: true });
  const partial = mkdtempSync(`${dir}.partial-`);
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(partial, name), text, { flag: "wx" });
    try {
      renameSync(partial, dir);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOTEMPTY" || code === "EEXIST" || code === "ENOTDIR") throw taken();
      throw error;
    }
  } finally {
    if (existsSync(partial)) rmSync(partial, { recursive: true, force: true });
  }
}

/** The file in each week's directory listing every E4 event of that week's population, drawn or not. */
export const E4_EVENTS = "E4-events.txt";

/**
 * The E4 events of every week drawn before `week` under `root`/samples: an event counts as a candidate miss in one week
 * only, even when a revised score would place it in a later one.
 */
export function countedEvents(root: string, week: string): { events: Set<string>; weeks: number } {
  const samples = path.join(root, "samples");
  const earlier = existsSync(samples) ? readdirSync(samples).filter((w) => /^\d{4}W\d{2}$/.test(w) && w < week) : [];
  const events = new Set<string>();
  let weeks = 0;
  for (const w of earlier) {
    const file = path.join(samples, w, E4_EVENTS);
    // A drawn week without its list would let its events count again: refuse rather than draw a sample that is off.
    if (!existsSync(file)) throw new Error(`accuracy sample: ${path.join(samples, w)} has no ${E4_EVENTS}; nothing read`);
    weeks += 1;
    for (const line of readFileSync(file, "utf8").split("\n")) if (line.trim()) events.add(line.trim());
  }
  return { events, weeks };
}

/** Counts only: what may go on the public board. */
export function summaryLines(samples: MetricSample[], week: string, since: Date, until: Date, unobserved = 0): string[] {
  return [
    `误差核对抽样 ${week}（只读快照：是，${since.toISOString()} 至 ${until.toISOString()}）`,
    ...(unobserved ? [`  没有首次公开时间记录、归不进任何一周的稿：${unobserved} 篇（不抽）`] : []),
    ...samples.map((s) => `  ${s.metric}：${s.strata.map((t) => `${t.name} 总体 ${t.population}、抽 ${t.drawn}`).join("；") || "无"}`),
  ];
}

async function main() {
  const { values } = parseArgs({ options: { n: { type: "string", default: String(DEFAULT_CASES) }, out: { type: "string" } } });
  const n = Number(values.n);
  if (!Number.isInteger(n) || n < 1 || n > 500) {
    console.error("usage: accuracy-sample.ts [--n 1..500] [--out <dir>]; nothing read");
    process.exit(2);
  }
  // Always the last whole Beijing week, read as the database stands now: a runtime snapshot. There is no way to name
  // another window, since what readers saw then (scores, withdrawals) cannot be rebuilt; a week not drawn in its own
  // week stays undrawn and is reported as missing, never filled in later.
  const snapshotAt = new Date();
  const until = weekStart(snapshotAt);
  const since = new Date(until.getTime() - 7 * 86_400_000);
  const week = isoWeek(new Date(until.getTime() - 1));
  await initializeDb("api");
  try {
    const root = path.resolve(values.out ?? path.join(tmpdir(), "aimine-eval"));
    const counted = countedEvents(root, week);
    const units = await readUnits(sql, since, until, snapshotAt, counted.events);
    const samples = METRICS.map((metric) => drawSample(metric, units[metric], n, week));
    const dir = path.join(root, "samples", week);
    publishWeek(dir, {
      ...Object.fromEntries(
        samples.map((s) => [
          `${s.metric}.jsonl`,
          s.cases.map((c) => JSON.stringify({ ...c, window_end: until.toISOString(), snapshot_at: snapshotAt.toISOString() })).join("\n") +
            (s.cases.length ? "\n" : ""),
        ]),
      ),
      [E4_EVENTS]: units.E4.map((u) => `${u.id}\n`)
        .sort()
        .join(""),
    });
    console.log(
      [
        ...summaryLines(samples, week, since, until, units.unobserved),
        `  运行时快照：${snapshotAt.toISOString()}`,
        `  之前各周已计入 E4 的事件：${counted.events.size} 件（读到 ${counted.weeks} 周的 ${E4_EVENTS}）`,
        `样本：${dir}/E{1,2,3,4}.jsonl（内部材料，只放私有评测仓库）`,
      ].join("\n"),
    );
  } finally {
    await closeDb();
  }
}

if (import.meta.main) await main();
