import { requireRuntimeRunning, assertRuntimeControl } from "../operations/lane-controls.ts";
import { projectParticipation, participationHash } from "./participation-read.ts";
import { HEAT_WINDOW_HOURS, HEAT_HALF_LIFE_HOURS } from "./heat-rule.ts";
import { reportEventEvidence, currentFactMembers } from "./report-context.ts";
import { reportFactEvidence } from "../publication/groups.ts";
import { pickRepresentative } from "../publication/representative.ts";
// Hot ranking: attention over the last 72 hours from independent participants.
// Each participant counts once per window (repeat collection does not add heat), decays with a
// 24-hour half-life, and the source time (not collection time) places evidence in the window.
import { sql } from "../db.ts";
import { tierRank, type HotEntry } from "./hot-read.ts";

export const HOT_RULE_VERSION = "heat-v6-72h-halflife24h-all-trend-net-of-decay-wire-is-issuer";
/**
 * The window is 72 hours every day (Owner 2026-11-13, TASK-0642: “周一到周日全部同时的”; until then 48 hours, 72 only on
 * Beijing Saturday to Monday, TASK-0599). The half-life stays 24 hours, so older reports still count for less.
 */
const WINDOW_HOURS = HEAT_WINDOW_HOURS;
/**
 * Every qualified event is listed (Owner 2026-11-13: “反正全部”), never padded. The bound only guards against runaway
 * data. It IS reached in production (2026-11-21: exactly 50 returned, the last at the two-source minimum), so reader copy says "up to 50 by heat", never "all that qualify".
 */
export const HOT_MAX_ENTRIES = 50;
const HALF_LIFE_HOURS = HEAT_HALF_LIFE_HOURS;
const MIN_PARTICIPANTS = 2;
/** Evidence is read this much further back than the window, for the comparison six hours earlier. */
const LOOKBACK_MARGIN_HOURS = 6;
/**
 * What six hours of time alone leave of the heat (0.84): the trend compares against this, so a story nobody has reported
 * on since is steady, not "down 16%" (TASK-0931; on 2026-12-08, 30 of 44 listed events showed that drop and nothing else).
 */
const SIX_HOUR_DECAY = 0.5 ** (LOOKBACK_MARGIN_HOURS / HEAT_HALF_LIFE_HOURS);
/** A story whose newest participation is older than this is cooling: nobody has taken it up again for a day. */
const COOLING_HOURS = 24;

/** The window for a ranking computed at `at`: 72 hours, whatever the day (kept as a function for the readers of old rankings). */
export function hotWindowHours(_at: Date): number {
  return WINDOW_HOURS;
}
const lookbackFrom = (at: Date) => new Date(at.getTime() - (hotWindowHours(at) + LOOKBACK_MARGIN_HOURS) * 3600000);

interface HeatRow {
  story_id: number;
  public_id: string;
  title: string;
  first_report_at: Date | null;
  latest_at: Date | null;
  participants: number;
  heat: number;
  heat_prev: number;
  /** The same two over the participants whose sources were caught up (the comparable group). */
  heat_obs: number;
  heat_prev_obs: number;
  /** Participants with a source whose collection was behind: their newest evidence may be missing. */
  behind_participants: number;
  /** The newest participation in the window. */
  last_signal_at: Date | null;
  uncomparable: number;
  recent6h: number;
  editorial_participants: number;
  signal_participants: number;
  /** Reporting sources that are neither the issuer's own channel nor a press-release wire (TASK-0931). */
  independent_participants: number;
}

interface SourceClock {
  id: string;
  lastOk: number | null;
  graceMs: number;
}

/** Scheduled sources and their last successful fetch (screenshot-reported and pushed sources cannot visibly fall behind). */
export async function sourceClocks(): Promise<SourceClock[]> {
  const rows = await sql<{ id: string; last_ok_at: Date | null; interval_minutes: number }[]>`
    SELECT id, last_ok_at, interval_minutes FROM sources WHERE enabled AND lane = 'news' AND kind IN ('rss', 'web_list', 'json_list')`;
  return rows.map((r) => ({ id: r.id, lastOk: r.last_ok_at?.getTime() ?? null, graceMs: Math.max(r.interval_minutes * 3, 90) * 60_000 }));
}

/**
 * Sources whose evidence up to `at` may be incomplete. Looking at the present (`grace`), a source is
 * behind after three intervals (at least 90 minutes) without a successful fetch; for an hour already
 * past, it has caught up once any fetch succeeded after that hour (evidence carries the source's time).
 */
function behindSources(clocks: SourceClock[], at: number, grace: boolean): Set<string> {
  return new Set(clocks.filter((c) => c.lastOk === null || c.lastOk < at - (grace ? c.graceMs : 0)).map((c) => c.id));
}

type HeatEvidence = Awaited<ReturnType<typeof reportEventEvidence>>["signals"];
async function currentHeatEvidence(at: Date, storyIds?: number[], includeHistory = false): Promise<HeatEvidence> {
  const from = lookbackFrom(at);
  const ids =
    storyIds ??
    (await sql<{ story_id: number }[]>`SELECT DISTINCT story_id FROM story_signals WHERE observed_at>${from} AND observed_at<=${at}`).map(
      (row) => row.story_id,
    );
  return (await reportEventEvidence(ids, [], new Date(at.getTime() + 1), includeHistory ? undefined : from)).signals;
}

/**
 * The heat of one story at `at` and six hours before, from its signals. Each participant counts once per window, at its
 * newest report. Null when nobody took part in the window.
 */
function storyHeat(signals: HeatEvidence, at: Date, behindSourceIds: ReadonlySet<string>) {
  const now = at.getTime(),
    prev = now - LOOKBACK_MARGIN_HOURS * 3600000;
  const nowFrom = now - WINDOW_HOURS * 3600000,
    prevFrom = prev - WINDOW_HOURS * 3600000;
  const seen = signals.map((row) => ({ ...row, time: row.observed_at.getTime() })).filter((row) => row.time > prevFrom && row.time <= now);
  const participants = [...Map.groupBy(seen, (row) => row.participant_key).values()].map((rows) => {
    const current = rows.filter((row) => row.time > nowFrom);
    const behind = rows.some((row) => behindSourceIds.has(row.source_id));
    // -Infinity where it did not take part: such a time decays to nothing.
    return {
      last: Math.max(...current.map((row) => row.time)),
      first: Math.min(...current.map((row) => row.time)),
      lastBefore: Math.max(...rows.filter((row) => row.time <= prev).map((row) => row.time)),
      behind,
      comparable: !behind && !rows.some((row) => row.source_since.getTime() > prevFrom),
      editorial: current.some((row) => row.kind === "editorial"),
      independent: current.some((row) => row.independent),
    };
  });
  const active = participants.filter((p) => p.last > nowFrom),
    comparable = participants.filter((p) => p.comparable);
  if (!active.length) return null;
  // Added in order of size, so equal evidence gives exactly equal heat.
  const sum = (list: typeof participants, time: "last" | "lastBefore", until: number) =>
    list
      .map((p) => 0.5 ** ((until - p[time]) / 3600000 / HALF_LIFE_HOURS))
      .sort((a, b) => a - b)
      .reduce((total, value) => total + value, 0);
  return {
    participants: active.length,
    heat: sum(participants, "last", now),
    heatBefore: sum(participants, "lastBefore", prev),
    /** The same two over the participants whose sources were watched throughout both windows. */
    comparableHeat: sum(comparable, "last", now),
    comparableHeatBefore: sum(comparable, "lastBefore", prev),
    uncomparable: participants.length - comparable.length,
    /** Participants with a source whose collection was behind: their newest evidence may be missing. */
    behind: active.filter((p) => p.behind).length,
    lastAt: Math.max(...active.map((p) => p.last)),
    recent6h: active.filter((p) => p.first > prev).length,
    editorial: active.filter((p) => p.editorial).length,
    /** Reporting sources that are neither the issuer's own channel nor a press-release wire (TASK-0931). */
    independent: active.filter((p) => p.independent).length,
  };
}

/** Compare two complete ranking windows (hotWindowHours) using currently valid independent participants. */
async function heatRows(at: Date, behind: ReadonlySet<string>, storyIds?: number[], supplied?: HeatEvidence): Promise<HeatRow[]> {
  const evidence = supplied ?? (await currentHeatEvidence(at, storyIds));
  if (!evidence.length) return [];
  const input = evidence.map((row) => ({
    story_id: row.story_id,
    participant_key: row.participant_key,
    source_id: row.source_id,
    kind: row.kind,
    observed_at: row.observed_at.toISOString(),
    source_since: row.source_since.toISOString(),
    independent: row.independent,
  }));
  const prev = new Date(at.getTime() - LOOKBACK_MARGIN_HOURS * 3600000);
  const windowHours = hotWindowHours(at);
  const nowFrom = new Date(at.getTime() - windowHours * 3600000),
    prevFrom = new Date(prev.getTime() - windowHours * 3600000);
  const decayNow = sql`power(0.5, extract(epoch FROM (${at}::timestamptz - last_at)) / 3600.0 / ${HALF_LIFE_HOURS})`;
  const decayPrev = sql`power(0.5, extract(epoch FROM (${prev}::timestamptz - last_prev)) / 3600.0 / ${HALF_LIFE_HOURS})`;
  const comparable = sql`NOT behind AND NOT late`;
  return sql<HeatRow[]>`
    WITH obs AS (
      SELECT story_id, participant_key,
        max(observed_at) FILTER(WHERE observed_at>${nowFrom}) AS last_at,
        min(observed_at) FILTER(WHERE observed_at>${nowFrom}) AS first_at,
        coalesce(bool_or(kind='editorial') FILTER(WHERE observed_at>${nowFrom}),false) AS editorial,
        max(observed_at) FILTER(WHERE observed_at<=${prev}) AS last_prev,
        bool_or(source_id=ANY(${[...behind]}::text[])) AS behind,
        bool_or(source_since>${prevFrom}) AS late,
        bool_or(independent) FILTER(WHERE observed_at>${nowFrom}) AS independent
      FROM pg_catalog.jsonb_to_recordset(${sql.json(input)}) AS cs(story_id bigint,participant_key text,source_id text,kind text,observed_at timestamptz,source_since timestamptz,independent boolean)
      WHERE observed_at>${prevFrom} AND observed_at<=${at}
      GROUP BY story_id,participant_key
    ), agg AS (
      SELECT story_id,
        count(*) FILTER(WHERE last_at IS NOT NULL) AS participants,
        coalesce(sum(${decayNow}) FILTER(WHERE last_at IS NOT NULL),0) AS heat,
        coalesce(sum(${decayPrev}) FILTER(WHERE last_prev IS NOT NULL),0) AS heat_prev,
        coalesce(sum(${decayNow}) FILTER(WHERE last_at IS NOT NULL AND ${comparable}),0) AS heat_obs,
        coalesce(sum(${decayPrev}) FILTER(WHERE last_prev IS NOT NULL AND ${comparable}),0) AS heat_prev_obs,
        count(*) FILTER(WHERE last_at IS NOT NULL AND behind) AS behind_participants,
        max(last_at) AS last_signal_at,
        count(*) FILTER(WHERE behind OR late) AS uncomparable,
        count(*) FILTER(WHERE first_at>${prev}) AS recent6h,
        count(*) FILTER(WHERE last_at IS NOT NULL AND editorial) AS editorial_participants,
        count(*) FILTER(WHERE last_at IS NOT NULL AND NOT editorial) AS signal_participants,
        count(*) FILTER(WHERE last_at IS NOT NULL AND independent) AS independent_participants
      FROM obs GROUP BY story_id HAVING count(*) FILTER(WHERE last_at IS NOT NULL)>0
    ) SELECT a.story_id,st.public_id::text AS public_id,st.title,st.first_report_at,st.latest_at,
      a.participants,a.heat,a.heat_prev,a.heat_obs,a.heat_prev_obs,a.behind_participants,a.last_signal_at,a.uncomparable,a.recent6h,a.editorial_participants,a.signal_participants,a.independent_participants
      FROM agg a JOIN stories st ON st.id=a.story_id WHERE st.merged_into IS NULL`;
}

function heatIndex(heat: number): number {
  return Math.round(heat * 100) / 10; // one decimal on the 10× scale shown to readers
}

export async function computeHotRanking(at = new Date()): Promise<{ id: number; entries: number }> {
  const control = await requireRuntimeRunning("news", ["publication"]);
  const observedStories = (
    await sql<{ story_id: number }[]>`SELECT DISTINCT story_id FROM story_signals WHERE observed_at>${lookbackFrom(at)} AND observed_at<=${at}`
  ).map((row) => row.story_id);
  const qualified = await currentHeatEvidence(at, observedStories, true);
  const evidence = [...new Map(qualified.map((row) => [`${row.story_id}:${row.article_id}`, row])).values()];
  const behind = behindSources(await sourceClocks(), at.getTime(), true);
  const allRows = await heatRows(at, behind, undefined, evidence);
  // At least two participants, one of them an independent reporting source: an issuer and the wire that carried its
  // release are one voice (TASK-0931).
  const rows = allRows.filter((r) => Number(r.participants) >= MIN_PARTICIPANTS && Number(r.independent_participants) >= 1);
  rows.sort((a, b) => Number(b.heat) - Number(a.heat) || (b.latest_at?.getTime() ?? 0) - (a.latest_at?.getTime() ?? 0));

  const entries: HotEntry[] = [];
  for (const r of rows) {
    if (entries.length >= HOT_MAX_ENTRIES) break;
    const facts = (await sql<{ id: number }[]>`SELECT id FROM facts WHERE story_id=${r.story_id}`).map((row) => row.id);
    const members = await currentFactMembers(facts),
      qualified = new Set(members.map((row) => `${row.fact_id}:${row.article_id}`));
    const reports = (await reportFactEvidence(facts, new Date(at.getTime() + 1))).filter((row) => qualified.has(`${row.fact_id}:${row.id}`));
    if (!reports.length) continue;
    const byFact = new Map<number, typeof reports>();
    for (const report of reports) byFact.set(report.fact_id!, [...(byFact.get(report.fact_id!) ?? []), report]);
    const sourceCount = (list: typeof reports) => new Set(list.map((report) => report.source_id)).size;
    const firstSeen = (list: typeof reports) => Math.min(...list.map((report) => report.timeline_at.getTime()));
    const leading = [...byFact.values()].sort((a, b) => sourceCount(b) - sourceCount(a) || firstSeen(a) - firstSeen(b) || a[0]!.fact_id! - b[0]!.fact_id!)[0]!;
    const selected = leading.filter((report) => report.selected),
      rep = pickRepresentative(selected.length ? selected : leading);
    const participantsByKey = new Map<string, { name: string; kind: "editorial" | "signal"; tier: string; at: Date }>();
    for (const signal of evidence
      .filter((signal) => Number(signal.story_id) === Number(r.story_id) && signal.observed_at.getTime() > at.getTime() - hotWindowHours(at) * 3600000)
      .sort((a, b) => Number(b.kind === "editorial") - Number(a.kind === "editorial") || b.observed_at.getTime() - a.observed_at.getTime())) {
      if (!participantsByKey.has(signal.participant_key))
        participantsByKey.set(signal.participant_key, { name: signal.source_name, kind: signal.kind, tier: signal.source_tier, at: signal.observed_at });
    }
    const participants = [...participantsByKey.values()];
    // The reporting sources of the window, latest first (signal participants are counted separately).
    const reporting = participants.filter((p) => p.kind === "editorial").sort((x, y) => y.at.getTime() - x.at.getTime());
    const heat = heatIndex(Number(r.heat));
    // The change against six hours before compares only participants whose sources were observed
    // throughout; with none of the earlier ones observed there is no comparison. It is measured against what time
    // alone would have left (SIX_HOUR_DECAY), so only new participation reads as a rise (TASK-0931).
    const prevAll = heatIndex(Number(r.heat_prev));
    const [cur, prev] = Number(r.uncomparable) > 0 ? [heatIndex(Number(r.heat_obs)), heatIndex(Number(r.heat_prev_obs))] : [heat, prevAll];
    const pct = prev > 0 ? cur / (prev * SIX_HOUR_DECAY) - 1 : null;
    const cooling = !!r.last_signal_at && at.getTime() - r.last_signal_at.getTime() > COOLING_HOURS * 3600000;
    const firstAt = r.first_report_at ?? reports[0]!.timeline_at;
    const isNew = at.getTime() - firstAt.getTime() < 6 * 3600 * 1000;
    const surge = Number(r.recent6h) >= 3 && Number(r.recent6h) / Number(r.participants) >= 0.5;
    const badges: HotEntry["badges"] = [];
    if (surge) badges.push("surge");
    if (isNew) badges.push("new");
    if (!surge && pct !== null && pct > 0.15) badges.push("rising");
    const sourceNames = [...new Set(reporting.map((x) => x.name))].slice(0, 8);
    entries.push({
      rank: entries.length + 1,
      storyId: r.story_id,
      storyPublicId: r.public_id,
      title: rep.title,
      heat,
      trend: prevAll <= 0 ? "new" : pct === null ? "unknown" : pct > 0.1 ? "up" : cooling ? "down" : "flat",
      trendPct: pct === null ? null : Math.round(pct * 1000) / 10,
      badges,
      evidenceHash: participationHash(
        evidence.filter((signal) => signal.story_id === r.story_id && signal.observed_at.getTime() > at.getTime() - hotWindowHours(at) * 3600000),
      ),
      participantCount: Number(r.participants),
      sourceCount: Number(r.editorial_participants),
      signalCount: Number(r.signal_participants),
      reportCount: reports.length,
      sourceNames,
      latestAt: (r.latest_at ?? at).toISOString(),
      firstReportAt: firstAt.toISOString(),
      representativeItemId: rep.id,
      representativeUrl: rep.url,
      representativeSource: rep.source_name,
      // 精选组 first by tier, the most recently active first within a tier (ordered before the cap).
      participants: participants
        .sort(
          (x, y) => Number(y.kind === "editorial") - Number(x.kind === "editorial") || tierRank(x.tier) - tierRank(y.tier) || y.at.getTime() - x.at.getTime(),
        )
        .slice(0, 40)
        .map(({ name, kind, tier }) => ({ name, kind, tier })),
    });
  }
  const row = await sql.begin(async (tx) => {
    await assertRuntimeControl(tx, control);
    await projectParticipation(tx, observedStories, evidence, at);
    const [saved] = await tx<{ id: number }[]>`INSERT INTO hot_rankings(computed_at,rule_version,entries,evidence,published)
      VALUES(${at},${HOT_RULE_VERSION},${tx.json(entries as never)},${tx.json({ windowHours: hotWindowHours(at), halfLifeHours: HALF_LIFE_HOURS, minParticipants: MIN_PARTICIPANTS, candidates: rows.length })},true) RETURNING id`;
    return saved!;
  });
  // Keep a bounded history of rankings, measured on this ranking's own clock: the database's now() would delete a
  // ranking computed for a time more than 30 days back the moment it is written.
  await sql`DELETE FROM hot_rankings WHERE computed_at < ${at}::timestamptz - interval '30 days'`;
  return { id: row!.id, entries: entries.length };
}

/**
 * Marks the hours whose heat may be missing something, so the charts leave them out: the source of a participant was
 * behind. A mark is lifted once the sources of all participants have fetched past that hour. The heat itself the charts
 * compute from the signals (participation-read.ts). The same pass refreshes the proof of nine days of participation.
 */
export async function snapshotHeat(at = new Date()): Promise<{ behind: number; repaired: number }> {
  const hour = new Date(Math.floor(at.getTime() / 3600000) * 3600000);
  const clocks = await sourceClocks();
  const marked = await sql<{ story_id: number; hour: Date }[]>`SELECT story_id,hour FROM story_heat_hourly
    WHERE NOT complete AND hour<=${hour} AND hour>${new Date(hour.getTime() - WINDOW_HOURS * 3600000)}`;
  const behindAt = new Map(
    [hour, ...marked.map((row) => row.hour)].map((h) => [h.getTime(), behindSources(clocks, h.getTime(), h.getTime() === hour.getTime())]),
  );
  const historyStories = (
    await sql<
      { story_id: number }[]
    >`SELECT DISTINCT story_id FROM story_signals WHERE observed_at>${new Date(at.getTime() - 9 * 86400000)} AND observed_at<=${at}`
  ).map((row) => row.story_id);
  const behind: number[] = [],
    caughtUp: Array<(typeof marked)[number]> = [];
  for (let i = 0; i < historyStories.length; i += 50) {
    const ids = historyStories.slice(i, i + 50),
      evidence = await currentHeatEvidence(at, ids, true);
    await sql.begin((tx) => projectParticipation(tx, ids, evidence, at));
    const byStory = Map.groupBy(evidence, (row) => row.story_id);
    for (const [story, signals] of byStory) if (storyHeat(signals, hour, behindAt.get(hour.getTime())!)?.behind) behind.push(story);
    for (const mark of marked) {
      const heat = storyHeat(byStory.get(mark.story_id) ?? [], mark.hour, behindAt.get(mark.hour.getTime())!);
      if (heat?.behind === 0) caughtUp.push(mark);
    }
  }
  await sql`INSERT INTO story_heat_hourly(story_id,hour,heat,participants,complete)
    SELECT story_id,${hour}::timestamptz,0,0,false FROM unnest(${behind}::bigint[]) AS late(story_id)
    ON CONFLICT(story_id,hour) DO UPDATE SET heat=0,participants=0,complete=false`;
  await sql`UPDATE story_heat_hourly h SET complete=true
    FROM unnest(${caughtUp.map((row) => row.story_id)}::bigint[],${caughtUp.map((row) => row.hour.toISOString())}::timestamptz[]) AS done(story_id,hour)
    WHERE h.story_id=done.story_id AND h.hour=done.hour`;
  return { behind: behind.length, repaired: caughtUp.length };
}
