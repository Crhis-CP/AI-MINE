import { correctedSourceTimes } from "./date-correction.ts";
import { beijingMidnight } from "@amp/contracts/time";
import { AUTOMATIC_BACKFILL_REASONS, decideTimeline } from "./timeline.ts";
import { beginMaterialGrouping } from "./grouping.ts";
import {
  MaterialSourceDateInput,
  type SourceDateParseResult,
  type SourceDateParseInput,
  type MaterialUpdateResult,
  type TimeAssertion,
  type SourceDateObservationInput,
} from "@amp/contracts/time-assertion";
import { readSourceDateContext, lockSourceDateConfiguration } from "../sources/store.ts";
import { refusedUse, lockCurrentSourcePolicies } from "../sources/permission-store.ts";
import { parseSourceDate, midnightClock, placeholderClock, placeholderDate, sourceDateReadingsAgree } from "../sources/date-extraction.ts";
import { sql, type Db, type Tx } from "../db.ts";
import { sha256, stableJson } from "../lib/ids.ts";
import { identityKeyForUrl } from "../lib/url.ts";
import { sourceDateVerdict } from "./source-time.ts";

type DateResult = Pick<MaterialUpdateResult, "revision" | "sourceTimeChanged" | "metadataChanged" | "sourceDateVersion" | "sourceDateOutcome">;
const ABSENT_LISTING_FIELD = "listing publication field absent";
const absentListingDate = (observation: SourceDateObservationInput, parsed: SourceDateParseResult) =>
  observation.locator === ABSENT_LISTING_FIELD && observation.raw === "" && parsed.reason === "missing" && !observation.alternatives?.length;

/** Permission → source configuration → material: the same lock order as source editing. */
export async function prepareDateMutation(tx: Tx, sourceId: string, input: MaterialSourceDateInput): Promise<void> {
  const observation = input.sourceDateObservation;
  if (!observation) return;
  if (observation.sourceId !== sourceId) throw new Error("Source date identity mismatch");
  await lockCurrentSourcePolicies(tx, [{ sourceId, permissionVersion: input.permissionVersion! }]);
  await lockSourceDateConfiguration(tx, sourceId, observation.configHash);
  const source = await readSourceDateContext(sourceId, tx);
  if (!source) throw new Error("Source date source missing");
  const use = { id: sourceId, lane: source.lane, permissionVersion: input.permissionVersion, urls: [observation.url] };
  const refused = await refusedUse(use, ["fetch", "store_metadata", "process_locally"], tx);
  if (refused) throw new Error(`Source date permission denied: ${refused.capability}/${refused.reason} (${new URL(observation.url).hostname})`);
}

/** Retain changed evidence and the last time seen; only current observations advance the current version. */
export async function commitDateObservation(
  tx: Tx,
  articleId: string,
  input: MaterialSourceDateInput,
  now: number,
  expectedRevision?: number,
): Promise<DateResult> {
  const [article] = await tx<
    {
      discovered_at: Date;
      published_at: Date | null;
      timeline_at: Date;
      backfill: boolean;
      backfill_reason: string | null;
      source_id: string;
      url: string;
      revision: number;
      source_date_version: string;
      source_date_state: string;
      source_date_observation_id: string | null;
    }[]
  >`
    SELECT discovered_at,published_at,timeline_at,backfill,backfill_reason,source_id, url, revision, source_date_version, source_date_state, source_date_observation_id FROM articles WHERE id = ${articleId} FOR UPDATE`;
  if (!article) throw new Error("Missing material");
  const result: DateResult = {
    revision: article.revision,
    sourceDateVersion: Number(article.source_date_version),
    metadataChanged: false,
    sourceTimeChanged: false,
    sourceDateOutcome: "unchanged",
  };
  const observation = input.sourceDateObservation;
  if (!observation) return result;
  if (observation.sourceId !== article.source_id) return { ...result, sourceDateOutcome: expectedRevision === undefined ? "unchanged" : "stale" };
  if (observation.url !== article.url && (!identityKeyForUrl(observation.url) || identityKeyForUrl(observation.url) !== identityKeyForUrl(article.url)))
    throw new Error("Source date URL identity mismatch");
  const stale = () => ({ ...result, sourceDateOutcome: "stale" as const });
  const inputRevision = expectedRevision ?? article.revision;
  if (inputRevision !== article.revision) {
    const [revision] = await tx`SELECT 1 FROM article_revisions WHERE article_id = ${articleId} AND revision = ${inputRevision}`;
    if (!revision) return stale(); // Never manufacture a material revision merely to retain evidence.
  }
  const [previous] = await tx<{ semantic_hash: string; result: SourceDateParseResult; observation: SourceDateObservationInput; observed_at: Date }[]>`
    SELECT semantic_hash, result, observation, observed_at FROM content.source_date_observations WHERE id = ${article.source_date_observation_id}`;
  const [recent] = await tx<{ id: string; semantic_hash: string; observed_at: Date; last_observed_at: Date | null }[]>`
    SELECT o.id, o.semantic_hash, o.observed_at, s.last_observed_at FROM content.source_date_observations o
    LEFT JOIN content.source_date_observation_seen s USING (article_id, revision, config_hash)
    WHERE o.article_id = ${articleId} AND o.revision = ${inputRevision} AND o.config_hash = ${observation.configHash}
    ORDER BY o.observed_at DESC, o.created_at DESC, o.id DESC LIMIT 1`;
  const { sourceId, configHash, alternatives, ...raw } = observation;
  const binding = { articleId, sourceId, revision: inputRevision, configHash };
  const primaryInput = { ...raw, binding };
  const parsed = parseSourceDate(primaryInput);
  if (
    !parsed.reason &&
    alternatives?.some((candidate) => {
      if (candidate.meaning !== raw.meaning) return false;
      const input: SourceDateParseInput = { ...raw, ...candidate, binding };
      return !sourceDateReadingsAgree(parsed, parseSourceDate(input), primaryInput, input);
    })
  ) {
    parsed.reason = "conflicting_candidates";
    parsed.evidence.interpretation = "conflict";
  }
  const source = await readSourceDateContext(sourceId, tx);
  if (!source) throw new Error("Source date source missing");
  // Policy owns date semantics. Persist the selected observation without applying news publication rules.
  let verdict =
    source.lane === "policy"
      ? { status: "pending" as const, reason: "not_source_publication" as const }
      : sourceDateVerdict("news", parsed.evidence, binding, now);
  const { observationId: _id, observedAt: _at, ...facts } = parsed.evidence;
  const semanticHash = sha256(stableJson({ facts, alternatives, permissionVersion: input.permissionVersion }));
  const id = recent?.semantic_hash === semanticHash ? recent.id : sha256(stableJson({ parsed, alternatives, permissionVersion: input.permissionVersion }));
  if (id !== recent?.id)
    await tx`INSERT INTO content.source_date_observations
    (id, article_id, source_id, revision, config_hash, permission_version, observation_id, observed_at, observation, result, semantic_hash)
    VALUES (${id}, ${articleId}, ${sourceId}, ${inputRevision}, ${configHash}, ${input.permissionVersion!},
      ${raw.observationId}, ${raw.observedAt}, ${tx.json(observation)}, ${tx.json(parsed)}, ${semanticHash}) ON CONFLICT (id) DO NOTHING`;
  await tx`INSERT INTO content.source_date_observation_seen(article_id, revision, config_hash, last_observed_at)
    VALUES (${articleId}, ${inputRevision}, ${configHash}, ${raw.observedAt})
    ON CONFLICT (article_id, revision, config_hash) DO UPDATE SET
      last_observed_at = greatest(content.source_date_observation_seen.last_observed_at, EXCLUDED.last_observed_at), updated_at = now()`;
  if (
    inputRevision !== article.revision ||
    result.sourceDateVersion !== input.expectedSourceDateVersion ||
    (recent && Math.max(recent.observed_at.getTime(), recent.last_observed_at?.getTime() ?? -Infinity) > Date.parse(observation.observedAt))
  )
    return stale();
  if ((await correctedSourceTimes([articleId], tx)).has(articleId)) return result;
  const old = previous && source.lane === "news" ? sourceDateVerdict("news", previous.result.evidence, binding, now) : null;
  const urlIdentity = identityKeyForUrl(article.url);
  const sameUrl = (url: string) => url === article.url || (!!urlIdentity && identityKeyForUrl(url) === urlIdentity);
  // A list with no configured date field says nothing about the date already read from its detail.
  // The missing observation and seen time above remain auditable; all CAS/permission checks still apply.
  if (
    absentListingDate(observation, parsed) &&
    article.source_date_state === "reliable" &&
    old?.status === "reliable" &&
    sameUrl(previous!.result.evidence.url)
  )
    return result;
  let selectedId = id;
  if (
    absentListingDate(observation, parsed) &&
    article.source_date_state === "pending" &&
    old?.status === "pending" &&
    old.reason === "unresolved" &&
    previous &&
    absentListingDate(previous.observation, previous.result) &&
    sameUrl(previous.result.evidence.url)
  ) {
    // Repair only this known loss on a later natural observation. The latest other observation
    // is a barrier: an explicit missing/conflicting date must never be skipped for an older date.
    const [candidate] = await tx<{ id: string; result: SourceDateParseResult }[]>`
      SELECT id,result FROM content.source_date_observations
      WHERE article_id=${articleId} AND source_id=${sourceId} AND revision=${inputRevision} AND config_hash=${configHash}
        AND NOT COALESCE(observation->>'locator'=${ABSENT_LISTING_FIELD} AND observation->>'raw'=''
          AND result->>'reason'='missing' AND COALESCE(observation->'alternatives','[]'::jsonb)='[]'::jsonb, false)
      ORDER BY observed_at DESC,created_at DESC,id DESC LIMIT 1`;
    const recovered = candidate ? sourceDateVerdict("news", candidate.result.evidence, binding, now) : null;
    if (recovered?.status === "reliable" && sameUrl(candidate!.result.evidence.url)) {
      verdict = recovered;
      selectedId = candidate!.id;
    }
  }
  if (previous?.semantic_hash === semanticHash && article.source_date_state === verdict.status) return result;
  const time = verdict.status === "reliable" ? verdict.time : null;
  // Midnight is an internal calendar anchor; the source TimeAssertion still has no UTC or clock time for a day-only source.
  const publishedAt = time?.utc ? new Date(time.utc) : time?.local_date ? beijingMidnight(time.local_date) : null;
  const automatic = AUTOMATIC_BACKFILL_REASONS.includes(article.backfill_reason ?? "");
  const explicit = automatic ? null : (article.backfill_reason ?? (article.backfill ? "existing-backfill" : null));
  // A date judged to be in the future keeps its own reason (it is automatic, so a reliable correction clears it).
  const future = verdict.status === "pending" && verdict.reason === "future" ? "future-publication-time" : null;
  const timeline = decideTimeline(publishedAt, article.discovered_at, explicit ?? future);
  const oldTime = article.source_date_state === "reliable" && old?.status === "reliable" ? old.time : null;
  const updated = await tx`UPDATE articles SET source_date_version = source_date_version + 1, source_date_observation_id = ${selectedId},
    source_date_state = ${verdict.status}, source_date_error = ${verdict.status === "pending" ? (parsed.reason ?? verdict.reason) : null},
    published_at = ${timeline.publishedAt}, published_at_claim = ${publishedAt},
    timeline_at=${timeline.timelineAt},backfill=${timeline.backfill},backfill_reason=${timeline.backfillReason}
    WHERE id = ${articleId} AND revision = ${article.revision} AND source_date_version = ${result.sourceDateVersion}
    RETURNING source_date_version`;
  if (updated.length !== 1) throw new Error("Source date version changed during commit");
  const timeIdentity = (value: typeof time) => stableJson(value ? [value.precision, value.utc, value.local_date, value.local_time, value.timezone] : null);
  const sourceTimeChanged = timeIdentity(oldTime) !== timeIdentity(time);
  if (sourceTimeChanged) await beginMaterialGrouping(articleId, article.revision, true, tx);
  return {
    ...result,
    sourceDateVersion: result.sourceDateVersion + 1,
    sourceDateOutcome: "applied",
    metadataChanged: true,
    sourceTimeChanged,
  };
}

export async function updateMaterialSourceDate(articleId: string, expectedRevision: number, input: MaterialSourceDateInput): Promise<DateResult> {
  const value = MaterialSourceDateInput.parse(input);
  if (!value.sourceDateObservation) throw new Error("Date observation required");
  return sql.begin(async (tx) => {
    await prepareDateMutation(tx, value.sourceDateObservation!.sourceId, value);
    return commitDateObservation(tx, articleId, value, Date.now(), expectedRevision);
  });
}

/** A reader obtains the actual material/evidence identity; it never assigns an observation to a newer revision. */
export async function materialDateHeads(sourceId: string, urls: string[], db: Db = sql) {
  if (!urls.length) return [];
  return db<{ id: string; url: string; revision: number; source_date_version: string }[]>`
    SELECT id, url, revision, source_date_version FROM articles WHERE source_id = ${sourceId} AND url IN ${db(urls)}`;
}

/**
 * Sources whose selected clock readings are all one midnight over several days (placeholderClock): what they
 * stamp is a date. Readings stored before collection recognised such a listing keep their evidence unchanged;
 * this reads them as the source means them.
 */
export async function placeholderClockSources(sourceIds: string[], db: Db = sql): Promise<Set<string>> {
  const ids = [...new Set(sourceIds)];
  if (!ids.length) return new Set();
  const rows = await db<{ source_id: string; precision: "minute" | "second"; local_date: string | null; local_time: string | null }[]>`
    SELECT a.source_id, o.result->'evidence'->'time'->>'precision' AS precision, o.result->'evidence'->'time'->>'local_date' AS local_date,
      o.result->'evidence'->'time'->>'local_time' AS local_time
    FROM articles a JOIN content.source_date_observations o ON o.id=a.source_date_observation_id
    WHERE a.source_id=ANY(${ids}::text[]) AND a.source_date_state='reliable' AND o.result->'evidence'->'time'->>'precision' IN ('minute','second')`;
  return new Set(ids.filter((id) => placeholderClock(rows.filter((row) => row.source_id === id))));
}

type SourceTimeBinding = { articleId: string; sourceId: string; revision: number; configHash: string };

/** Selected source date evidence only. Publication receives no locator, excerpt, permission record or parser state. */
export async function materialSourceTime(binding: SourceTimeBinding, dateVersion: number, now: number, db: Db = sql) {
  return (await materialSourceTimes([{ binding, dateVersion }], now, db)).get(binding.articleId) ?? null;
}

/** The same reading for several different articles at once; an article without a reliable date has no entry. */
export async function materialSourceTimes(items: { binding: SourceTimeBinding; dateVersion: number }[], now: number, db: Db = sql) {
  const corrected = await correctedSourceTimes(
    items.map((item) => item.binding.articleId),
    db,
  );
  const times = new Map([...corrected].filter((entry): entry is [string, TimeAssertion] => entry[1] !== null));
  const dated = items.filter(({ binding, dateVersion }) => !corrected.has(binding.articleId) && Number.isSafeInteger(dateVersion) && dateVersion > 0);
  if (!dated.length) return times;
  const bindings = dated.map((item) => item.binding);
  const rows = await db<{ id: string; result: SourceDateParseResult }[]>`
    SELECT a.id, o.result
    FROM unnest(${bindings.map((b) => b.articleId)}::text[], ${bindings.map((b) => b.sourceId)}::text[], ${bindings.map((b) => b.revision)}::int[],
      ${bindings.map((b) => b.configHash)}::text[], ${dated.map((item) => item.dateVersion)}::bigint[]) AS i(id, source_id, revision, config_hash, date_version)
    JOIN articles a ON a.id=i.id AND a.source_id=i.source_id AND a.revision=i.revision AND a.source_date_version=i.date_version
    JOIN content.source_date_observations o ON o.id=a.source_date_observation_id
    WHERE a.source_date_state='reliable' AND o.article_id=a.id AND o.source_id=a.source_id AND o.revision=a.revision AND o.config_hash=i.config_hash`;
  const midnights: SourceTimeBinding[] = [];
  for (const binding of bindings) {
    const verdict = sourceDateVerdict("news", rows.find((row) => row.id === binding.articleId)?.result?.evidence, binding, now);
    if (verdict.status !== "reliable") continue;
    times.set(binding.articleId, verdict.time);
    if (midnightClock(verdict.time)) midnights.push(binding);
  }
  // A midnight that every reading of the source repeats is its date column, not a time of day.
  const placeholders = await placeholderClockSources(
    midnights.map((binding) => binding.sourceId),
    db,
  );
  for (const { articleId, sourceId } of midnights) if (placeholders.has(sourceId)) times.set(articleId, placeholderDate(times.get(articleId)!));
  return times;
}
