// The weekly accuracy sample (TASK-0787): draws, read-only, the cases two judges answer against
// docs/05-quality/selection-handbook.md for the four sampled error kinds, stratum by stratum, with each stratum's size,
// so packages/backend/src/pipeline/accuracy/metrics.ts can turn their answers into error rates with honest bounds.
//   E1 prefilter false block   articles whose latest model prefilter verdict in the window is BLOCK
//   E2 noise in 全部            articles readers can see in 全部 in the window (the list's own conditions)
//   E3 精选 false select         events with an article readers see as 精选 in the window
//   E4 精选 miss                 events in 全部 in the window with no 精选 article and an article scored 45 or more
// Every case carries `system_answer`: the system's own answer to the handbook question the judges answer for that
// kind (E1, E2: "should this article be in 全部?"; E3, E4: "should this event be featured?").
// It writes no row, calls no model, and runs in one read-only transaction. The cases hold titles of articles never
// published and the model's reasons: internal material for the private evaluation repository, never a public page.
//   docker compose exec -T api node scripts/accuracy-sample.ts [--days 7] [--n 80] [--until <ISO time>] [--out <dir>]
// By default the window is the last whole Beijing week; a week already drawn is never drawn over.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { closeDb, initializeDb, type Sql, sql, type Tx } from "@amp/backend/db";
import { browseFloorCondition, listedCondition, selectedCondition } from "../packages/backend/src/publication/items.ts";
import { readOnly } from "./eval-replay.ts";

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
  const total = units.length;
  const strata: MetricSample["strata"] = [];
  const drawn: SampleCase[] = [];
  for (const name of names) {
    const members = byStratum.get(name)!;
    const want = Math.min(members.length, Math.max(1, Math.round((cases * members.length) / total)));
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

interface ArticleRow {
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
function eventUnits(rows: (ArticleRow & { event: string })[], answer: boolean, stratum: (articles: CaseArticle[]) => string): Unit[] {
  const events = new Map<string, ArticleRow[]>();
  for (const r of rows) events.set(r.event, [...(events.get(r.event) ?? []), r]);
  return [...events].map(([event, members]) => {
    const articles = members.map(article).sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || (a.article_id < b.article_id ? -1 : 1));
    return { id: event, stratum: stratum(articles), system_answer: answer, system_reason: members[0]!.reason, articles: articles.slice(0, EVENT_ARTICLES) };
  });
}

const missStratum = (articles: CaseArticle[]) => ((articles[0]?.score ?? 0) >= 55 ? "score-55-up" : "score-45-55");

/** Reads every unit of the four kinds in [since, until) inside one read-only transaction. */
export async function readUnits(db: Sql, since: Date, until: Date): Promise<Record<Metric, Unit[]>> {
  return readOnly(db, async (tx: Tx) => {
    const [{ read_only } = { read_only: "" }] = await tx<{ read_only: string }[]>`SELECT current_setting('transaction_read_only') AS read_only`;
    if (read_only !== "on") throw new Error("accuracy sample: the transaction is not read-only; nothing read");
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
    // E2: what an unsearched 全部 shows (publication/groups.ts scope "all"), placed in the window by its archive date.
    const pool = await tx<ArticleRow[]>`
      SELECT p.article_id AS id, 'pool' AS stratum, p.reason, s.name AS source, coalesce(p.original_title, p.title) AS title,
        coalesce(p.summary, p.source_excerpt) AS excerpt, p.url, p.score::text AS score
      FROM publications p JOIN sources s ON s.id = p.source_id
      WHERE ${listedCondition(until)} AND p.eligible ${browseFloorCondition(true)} AND p.timeline_at >= ${since} AND p.timeline_at < ${until}`;
    // E3 and E4: events (a story, or an article outside any story) with an article in 全部 in the window.
    const listed = await tx<(ArticleRow & { event: string; featured: boolean })[]>`
      SELECT p.article_id AS id, '' AS stratum, p.reason, s.name AS source, coalesce(p.original_title, p.title) AS title,
        coalesce(p.summary, p.source_excerpt) AS excerpt, p.url, p.score::text AS score,
        coalesce('story-' || p.story_id::text, 'article-' || p.article_id) AS event,
        (${selectedCondition(until)}) AS featured
      FROM publications p JOIN sources s ON s.id = p.source_id
      WHERE ${listedCondition(until)} AND p.eligible AND p.timeline_at >= ${since} AND p.timeline_at < ${until}`;
    // E3: events with a 精选 article in the window. E4 leaves out every event readers see as featured by `until`,
    // whenever its pick came: a follow-up in the window of an event featured the week before is not a miss.
    const featuredEvents = new Set(listed.filter((r) => r.featured).map((r) => r.event));
    const stories = [...new Set(listed.map((r) => r.event).filter((e) => e.startsWith("story-")))].map((e) => Number(e.slice("story-".length)));
    const featuredBefore = await tx<{ event: string }[]>`
      SELECT DISTINCT 'story-' || p.story_id::text AS event FROM publications p
      WHERE p.story_id = ANY(${stories}::bigint[]) AND ${selectedCondition(until)} AND p.timeline_at < ${until}`;
    const featuredByUntil = new Set([...featuredEvents, ...featuredBefore.map((r) => r.event)]);
    const featured = listed.filter((r) => featuredEvents.has(r.event));
    const unfeatured = listed.filter((r) => !featuredByUntil.has(r.event));
    const eventMax = new Map<string, number>();
    for (const r of unfeatured) eventMax.set(r.event, Math.max(eventMax.get(r.event) ?? -1, r.score === null ? -1 : Number(r.score)));
    const nearMiss = unfeatured.filter((r) => (eventMax.get(r.event) ?? -1) >= 45);
    return {
      E1: articleUnits(blocked, false),
      E2: articleUnits(pool, true),
      E3: eventUnits(featured, true, () => "featured"),
      E4: eventUnits(nearMiss, false, missStratum),
    };
  });
}

/** Counts only: what may go on the public board. */
export function summaryLines(samples: MetricSample[], week: string, since: Date, until: Date): string[] {
  return [
    `误差核对抽样 ${week}（只读事务：是，${since.toISOString()} 至 ${until.toISOString()}）`,
    ...samples.map((s) => `  ${s.metric}：${s.strata.map((t) => `${t.name} 总体 ${t.population}、抽 ${t.drawn}`).join("；") || "无"}`),
  ];
}

async function main() {
  const { values } = parseArgs({
    options: {
      days: { type: "string", default: "7" },
      n: { type: "string", default: String(DEFAULT_CASES) },
      out: { type: "string" },
      until: { type: "string" },
    },
  });
  const days = Number(values.days);
  const n = Number(values.n);
  const until = values.until ? new Date(values.until) : weekStart(new Date());
  if (!Number.isInteger(days) || days < 1 || days > 31 || !Number.isInteger(n) || n < 1 || n > 500 || Number.isNaN(until.getTime())) {
    console.error("usage: accuracy-sample.ts [--days 1..31] [--n 1..500] [--until <ISO time>] [--out <dir>]; nothing read");
    process.exit(2);
  }
  const since = new Date(until.getTime() - days * 86_400_000);
  const week = isoWeek(new Date(until.getTime() - 1));
  await initializeDb("api");
  try {
    const units = await readUnits(sql, since, until);
    const samples = METRICS.map((metric) => drawSample(metric, units[metric], n, week));
    const dir = path.join(path.resolve(values.out ?? path.join(tmpdir(), "aimine-eval")), "samples", week);
    // A sample handed to the judges is never replaced: its case numbers are what their answers point at.
    if (existsSync(dir)) throw new Error(`accuracy sample: ${dir} exists; a week is drawn once (move it away to draw again)`);
    mkdirSync(dir, { recursive: true });
    for (const s of samples)
      writeFileSync(
        path.join(dir, `${s.metric}.jsonl`),
        s.cases.map((c) => JSON.stringify({ ...c, sampled_at: until.toISOString() })).join("\n") + (s.cases.length ? "\n" : ""),
        { flag: "wx" },
      );
    console.log([...summaryLines(samples, week, since, until), `样本：${dir}/E{1,2,3,4}.jsonl（内部材料，只放私有评测仓库）`].join("\n"));
  } finally {
    await closeDb();
  }
}

if (import.meta.main) await main();
