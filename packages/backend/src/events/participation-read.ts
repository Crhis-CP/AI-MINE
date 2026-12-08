import { sql, type Db } from "../db.ts";
import { publicParticipationBindings } from "../publication/groups.ts";
import { publicParticipationSources } from "../sources/participants.ts";
import { publicMaterialVersions } from "../content/grouping.ts";
import type { reportEventEvidence } from "./report-context.ts";
import { sha256, stableJson } from "../lib/ids.ts";
import { HEAT_HALF_LIFE_HOURS, HEAT_RETIME_MARGIN_MS, HEAT_WINDOW_HOURS, heatTime } from "./heat-rule.ts";
import { publicSourceTime } from "../publication/source-time.ts";

export type QualifiedSignal = {
  story_id: number;
  article_id: string;
  participant_key: string;
  source_id: string;
  kind: "editorial" | "signal";
  observed_at: Date;
  qualified_fact_id: number | null;
  material_revision: number;
  source_date_version: string;
  publication_revision: number | null;
  source_since: Date;
  source_behind?: boolean;
};
export function participationHash(rows: Array<Pick<QualifiedSignal, "article_id" | "participant_key" | "kind" | "observed_at">>) {
  return sha256(
    stableJson(
      rows.map((row) => [row.article_id, row.participant_key, row.kind, row.observed_at.toISOString()]).sort((a, b) => String(a).localeCompare(String(b))),
    ),
  );
}
/** Store bounded proof fields alongside the existing observations; no model text or operator reasons. */
export async function projectParticipation(db: Db, storyIds: number[], rows: Awaited<ReturnType<typeof reportEventEvidence>>["signals"], at: Date) {
  if (!storyIds.length) return;
  const unique = new Map(rows.map((row) => [`${row.story_id}:${row.article_id}`, row]));
  const values = [...unique.values()];
  await db`UPDATE story_signals SET qualified_at=NULL WHERE story_id=ANY(${storyIds}::bigint[]) AND qualified_at IS NOT NULL
    AND (story_id::text || ':' || article_id) <> ALL(${[...unique.keys()]}::text[])`;
  for (let i = 0; i < values.length; i += 500) {
    const batch = values.slice(i, i + 500).map((row) => ({
      story_id: row.story_id,
      article_id: row.article_id,
      participant_key: row.participant_key,
      kind: row.kind,
      fact_id: row.fact_id,
      material_revision: row.material_revision,
      source_date_version: row.source_date_version,
      publication_revision: row.publication_revision,
      source_since: row.source_since.toISOString(),
    }));
    await db`UPDATE story_signals ss SET qualified_at=${at},participant_key=proof.participant_key,kind=proof.kind,qualified_fact_id=proof.fact_id,
      material_revision=proof.material_revision,source_date_version=proof.source_date_version,publication_revision=proof.publication_revision,source_since=proof.source_since
      FROM pg_catalog.jsonb_to_recordset(${db.json(batch)}) AS proof(story_id bigint,article_id text,participant_key text,kind text,fact_id bigint,material_revision integer,source_date_version bigint,publication_revision integer,source_since timestamptz)
      WHERE ss.story_id=proof.story_id AND ss.article_id=proof.article_id AND (ss.qualified_at IS NULL OR
        (ss.participant_key,ss.kind,ss.qualified_fact_id,ss.material_revision,ss.source_date_version,ss.publication_revision,ss.source_since)
        IS DISTINCT FROM (proof.participant_key,proof.kind,proof.fact_id,proof.material_revision,proof.source_date_version,proof.publication_revision,proof.source_since))`;
  }
}
/** Current public checks refine the worker proof; a reader never calls private grouping or a model. */
export async function publicParticipation(storyIds: number[], at: Date, from?: Date): Promise<QualifiedSignal[]> {
  if (!storyIds.length) return [];
  const rows = await sql<
    QualifiedSignal[]
  >`SELECT story_id,article_id,participant_key,source_id,kind,observed_at,qualified_fact_id,material_revision,source_date_version::text,publication_revision,source_since
    FROM story_signals WHERE story_id=ANY(${storyIds}::bigint[]) AND qualified_at IS NOT NULL AND observed_at<=${at}
      ${from ? sql`AND observed_at>${new Date(from.getTime() - HEAT_RETIME_MARGIN_MS)}` : sql``}`;
  const ids = [...new Set(rows.map((row) => row.article_id))];
  const [bindings, sources, materials] = await Promise.all([
    publicParticipationBindings(ids),
    publicParticipationSources([...new Set(rows.map((row) => row.source_id))]),
    publicMaterialVersions(ids),
  ]);
  const byId = new Map(bindings.map((row) => [row.id, row])),
    bySource = new Map(sources.map((row) => [row.id, row])),
    byMaterial = new Map(materials.map((row) => [row.id, row]));
  return rows.flatMap((row) => {
    const source = bySource.get(row.source_id),
      publication = byId.get(row.article_id),
      material = byMaterial.get(row.article_id);
    if (
      source?.lane !== "news" ||
      source.participation_mode !== (row.kind === "editorial" ? "editorial" : "hot_signal") ||
      publication?.operator_withdrawn ||
      publication?.admission_allowed === false
    )
      return [];
    if (material?.revision !== row.material_revision || material.source_date_version !== row.source_date_version) return [];
    if (
      row.kind === "editorial" &&
      !(
        publication?.visibility === "public" &&
        publication.eligible &&
        publication.revision === row.publication_revision &&
        publication.source_id === row.source_id &&
        publication.fact_id === row.qualified_fact_id &&
        publication.story_id === row.story_id &&
        (!publication.selected || (!!publication.visible_after && publication.visible_after <= at))
      )
    )
      return [];
    // The same clock as the ranking's evidence (reportEventEvidence): a date-only report counts from when it was first seen.
    const observed_at =
      row.kind === "editorial" && publication
        ? heatTime(row.observed_at, publicSourceTime(publication.source_time)?.precision === "date", publication.discovered_at)
        : row.observed_at;
    if (observed_at.getTime() > at.getTime() || (from && observed_at.getTime() <= from.getTime())) return [];
    const source_behind =
      source.enabled &&
      ["rss", "web_list", "json_list"].includes(source.kind) &&
      (!source.last_ok_at || source.last_ok_at.getTime() < at.getTime() - Math.max(source.interval_minutes * 3, 90) * 60000);
    return [{ ...row, observed_at, source_behind }];
  });
}
const HOUR = 3600000;

/**
 * Hourly heat from the signals, on the ranking's own rule (72-hour window, 24-hour half-life). One participant cohort is
 * used across the entire plot: sources added after its observation window began are left out, so an expanded source set
 * does not masquerade as a rise.
 */
export function comparableHeatSeries(hours: Date[], signals: QualifiedSignal[]) {
  if (!hours.length) return [];
  const since = hours[0]!.getTime() - HEAT_WINDOW_HOURS * HOUR;
  const late = new Set(signals.filter((row) => row.source_since.getTime() > since).map((row) => row.participant_key));
  const times = new Map<string, number[]>();
  for (const row of signals)
    if (!late.has(row.participant_key)) times.set(row.participant_key, [...(times.get(row.participant_key) ?? []), row.observed_at.getTime()]);
  const points = hours.map((hour) => {
    let heat = 0,
      participants = 0;
    for (const list of times.values()) {
      const valid = list.filter((time) => time <= hour.getTime() && time > hour.getTime() - HEAT_WINDOW_HOURS * HOUR);
      if (!valid.length) continue;
      heat += 0.5 ** ((hour.getTime() - Math.max(...valid)) / HOUR / HEAT_HALF_LIFE_HOURS);
      participants++;
    }
    return { hour, heat: Math.round(heat * 100) / 10, participants };
  });
  return points.some((point) => point.heat > 0) ? points : [];
}

/**
 * Hourly heat of each story over the last `days` (TASK-0930). Every hour is computed from the signals, which carry the
 * source's time, so a chart no longer starts only when the hourly snapshot first saw the story (it used to begin mid-air,
 * or show a few hours at the far right, for a story formed after its first reports). An hour the snapshot marked
 * incomplete (a participant's source was behind) is still left out, as a gap. `fullRange` keeps every hour of the range,
 * zero before the first report (the board's 24-hour lines); otherwise a series runs from the hour before its first report
 * to its last hour with heat (the story page).
 */
export async function publicHeatSeriesMany(storyIds: number[], now = new Date(), days = 7, fullRange = false) {
  const out = new Map<number, ReturnType<typeof comparableHeatSeries>>();
  if (!storyIds.length) return out;
  const end = Math.floor(now.getTime() / HOUR) * HOUR,
    start = end - days * 24 * HOUR;
  const [signals, incomplete] = await Promise.all([
    publicParticipation(storyIds, now, new Date(start - HEAT_WINDOW_HOURS * HOUR)),
    sql<{ story_id: number; hour: Date }[]>`
      SELECT story_id,hour FROM story_heat_hourly WHERE story_id=ANY(${storyIds}::bigint[]) AND NOT complete AND hour>=${new Date(start)} AND hour<=${now}`,
  ]);
  for (const id of storyIds) {
    const own = signals.filter((row) => Number(row.story_id) === Number(id));
    if (!own.length) {
      out.set(id, []);
      continue;
    }
    const first = Math.min(...own.map((row) => row.observed_at.getTime()));
    const from = fullRange ? start : Math.max(start, Math.floor(first / HOUR) * HOUR);
    const hours: Date[] = [];
    for (let t = from; t <= end; t += HOUR) hours.push(new Date(t));
    let series = comparableHeatSeries(hours, own);
    if (!fullRange) {
      let last = series.length - 1;
      while (last >= 0 && series[last]!.heat === 0) last--;
      series = series.slice(0, last + 1);
    }
    const gaps = new Set(incomplete.filter((row) => Number(row.story_id) === Number(id)).map((row) => row.hour.getTime()));
    out.set(
      id,
      series.filter((point) => !gaps.has(point.hour.getTime())),
    );
  }
  return out;
}
export async function publicHeatSeries(storyId: number, now = new Date(), days = 7) {
  return (await publicHeatSeriesMany([storyId], now, days)).get(storyId) ?? [];
}
