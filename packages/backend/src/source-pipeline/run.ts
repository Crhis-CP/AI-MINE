// The automatic source pipeline (TASK-0770, docs/runbooks/source-pipeline.md): every tick it probes due candidates, starts isolated trials, promotes trials that delivered and repairs or pauses
// pipeline sources that broke. Every change to a source goes through the audited admin operations as
// "pipeline:sources"; a source a person changed afterwards is released and never touched again (iron rule 7).
import { catalogueProblems, normalizeCandidateUrl, type CandidateFile, type SourceCandidateEntry } from "@amp/industry/source-candidates";
import { PUBLISHER_DEFAULTS, SOURCE_PIPELINE, retryAfterDays, type CandidatePublisher } from "@amp/industry/source-pipeline";
import { setTimeout as delay } from "node:timers/promises";
import { sql, type Db } from "../db.ts";
import { sourceCollectionEnabled } from "../config.ts";
import { sha256, stableJson } from "../lib/ids.ts";
import { requireRuntimeRunning, RuntimeControlPaused, runtimeControlSnapshot } from "../operations/lane-controls.ts";
import { sourceTargetFetchEvidence } from "../acquisition/target-evidence.ts";
import { sourceTargetMaterialEvidence } from "../content/target-evidence.ts";
import { createSource, findDuplicateSource, sourceIdentity, updateSource } from "../admin/sources.ts";
import { previewSource } from "../sources/preview.ts";
import { Conflict } from "../sources/store.ts";
import { requestSourcePreview, runSourcePreview, sourcePreviewState } from "../admin/source-previews.ts";
import { hostReadyAt } from "../acquisition/pacing.ts";
import { probeCandidate, type Attempt, type Preview, type ProbeOutcome } from "./probe.ts";

export const PIPELINE_ACTOR = "pipeline:sources";
type PipelineMode = "off" | "trial" | "on";
type Row = {
  id: string;
  url: string;
  country: string;
  region: string;
  publisher: CandidatePublisher;
  language: string | null;
  name: string;
  hint: Partial<SourceCandidateEntry>;
  state: string;
  reason: string | null;
  source_id: string | null;
  /** The source's person-controlled settings as the pipeline last committed them, and that version's time (see ownSource). */
  source_fingerprint: string | null;
  source_seen_at: Date | null;
  /** The fingerprint a pipeline write about to commit will leave, and when it started (see pipelineWrite). */
  pending_fingerprint: string | null;
  pending_at: Date | null;
  attempts: number;
  trial_started_at: Date | null;
};
interface PipelineDeps {
  preview?: Preview;
  probe?: (candidate: Row & { kind?: Attempt["kind"] }, preview: Preview) => Promise<ProbeOutcome>;
  now?: () => number;
}

/** settings 'sources.pipeline': "off" (default), "trial" (probe and run trials, promote nothing) or "on". */
async function pipelineMode(): Promise<PipelineMode> {
  const [row] = await sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key='sources.pipeline'`;
  return row?.value === "trial" || row?.value === "on" ? row.value : "off";
}

const candidateId = (url: string) => `c${sha256(normalizeCandidateUrl(url)).slice(0, 16)}`;
const hintOf = (c: SourceCandidateEntry) => {
  const { url: _u, name: _n, region: _r, publisher: _p, language: _l, note: _note, ...hint } = c;
  return hint;
};

/**
 * Imports one country's candidate file (scripts/source-candidates.ts). New entries become pending; a changed entry
 * (any field, the name included) is rewritten and makes a parked, rejected or retired candidate due again. An entry URL
 * belongs to one country: when another country already lists it (and has not retired it), the entry is reported as a
 * conflict and left alone. With retireMissing, that country's pending and parked candidates the file no longer lists stop
 * being probed (running sources keep running). The dry run counts exactly what the import would write.
 */
export async function importCandidates(file: CandidateFile, opts: { apply: boolean; retireMissing?: boolean }) {
  const problems = catalogueProblems([file]);
  if (problems.length) throw new Error(`候选文件有问题：\n${problems.join("\n")}`);
  const ids = file.candidates.map((c) => candidateId(c.url));
  const existing = new Map(
    (
      await sql<{ id: string; country: string; hint_hash: string; state: string }[]>`SELECT id,country,hint_hash,state FROM sources.source_candidates
        WHERE country=${file.country} OR id=ANY(${ids})`
    ).map((r) => [r.id, r]),
  );
  let added = 0,
    changed = 0,
    unchanged = 0;
  const conflicts: string[] = [];
  for (const c of file.candidates) {
    const hint = hintOf(c),
      hash = sha256(stableJson([c.url.trim(), c.name, c.region, c.publisher, c.language, hint])),
      id = candidateId(c.url),
      before = existing.get(id);
    if (before && before.country !== file.country && before.state !== "retired") {
      conflicts.push(`${c.url}（已在 ${before.country} 的候选里）`);
      continue;
    }
    if (before && before.hint_hash === hash && before.state !== "retired") {
      unchanged++;
      continue;
    }
    if (!opts.apply) {
      if (before) changed++;
      else added++;
      continue;
    }
    // The receipt is what the database did: a row inserted, a row actually changed, or neither (unchanged, or the URL
    // belongs to another country, which may have won a race since the read above).
    const inserted = await sql`INSERT INTO sources.source_candidates (id,url,country,region,publisher,language,name,hint,hint_hash)
      VALUES (${id},${c.url.trim()},${file.country},${c.region},${c.publisher},${c.language},${c.name},${sql.json(hint as never)},${hash})
      ON CONFLICT (id) DO NOTHING RETURNING id`;
    if (inserted.length) {
      added++;
      continue;
    }
    const updated = await sql`UPDATE sources.source_candidates SET url=${c.url.trim()},country=${file.country},name=${c.name},region=${c.region},
        publisher=${c.publisher},language=${c.language},hint=${sql.json(hint as never)},hint_hash=${hash},updated_at=now(),
        state=CASE WHEN state IN ('parked','rejected','retired') THEN 'pending' ELSE state END,
        attempts=CASE WHEN state IN ('parked','rejected','retired') THEN 0 ELSE attempts END,
        next_probe_at=CASE WHEN state IN ('parked','rejected','retired') THEN now() ELSE next_probe_at END
      WHERE id=${id} AND (country=${file.country} OR state='retired') AND (hint_hash<>${hash} OR state='retired') RETURNING id`;
    if (updated.length) {
      changed++;
      continue;
    }
    const [current] = await sql<{ country: string }[]>`SELECT country FROM sources.source_candidates WHERE id=${id}`;
    if (current && current.country !== file.country) conflicts.push(`${c.url}（已在 ${current.country} 的候选里）`);
    else unchanged++;
  }
  const listed = new Set(ids);
  const missing = [...existing.values()]
    .filter((r) => r.country === file.country && !listed.has(r.id) && ["pending", "parked"].includes(r.state))
    .map((r) => r.id);
  let retired = opts.retireMissing ? missing.length : 0;
  if (opts.apply && opts.retireMissing && missing.length)
    retired = (
      await sql`UPDATE sources.source_candidates SET state='retired',updated_at=now()
        WHERE id=ANY(${missing}) AND country=${file.country} AND state IN ('pending','parked') RETURNING id`
    ).length;
  return { country: file.country, added, changed, unchanged, conflicts, retired, apply: opts.apply };
}

/** The entry URL as the candidate file wrote it. */
const entryUrl = (row: Row) => row.url;

async function park(row: Row, reason: string, extra: { probe?: unknown; retryAt?: Date } = {}, now = Date.now()) {
  const attempts = row.attempts + 1,
    days = reason === "deferred" ? null : retryAfterDays(reason, attempts);
  const next = extra.retryAt ?? (reason === "deferred" ? new Date(Date.now() + 10 * 60_000) : days === null ? null : new Date(now + days * 86400_000));
  await sql`UPDATE sources.source_candidates SET state=${reason === "deferred" ? "pending" : "parked"},reason=${reason},
    attempts=${reason === "deferred" ? row.attempts : attempts},next_probe_at=${next ?? new Date("9999-01-01")},lease_until=NULL,
    last_probe=COALESCE(${extra.probe ? sql.json(extra.probe as never) : null}::jsonb,last_probe),updated_at=now() WHERE id=${row.id}`;
}

/** Creates the source paused, previews it with the production path, then enables it isolated (F-SRC-03). */
async function startTrial(row: Row, attempt: Attempt, probe: unknown, repair = false): Promise<string> {
  const defaults = PUBLISHER_DEFAULTS[row.publisher];
  const id = row.source_id ?? autoId(row);
  const url = String(attempt.config.feedUrl ?? attempt.config.url);
  if (!row.source_id) {
    const created = await createSource(
      {
        id,
        name: row.name,
        kind: attempt.kind,
        config: attempt.config,
        tier: row.hint.tier ?? defaults.tier,
        participation_mode: "isolated",
        interval_minutes: 60,
        first_party: row.hint.first_party ?? defaults.first_party,
        tags: [...new Set([row.country, row.region])],
        // News full text on our own pages, no redistribution (Owner 2026-11-07).
        site_fulltext: true,
        syndicate_fulltext: false,
        permission_scope: {
          hosts: [...new Set([new URL(url).hostname, new URL(entryUrl(row)).hostname])],
          path_prefixes: ["/"],
          document_types: [],
          excluded_content: [],
        },
        attachments_in_scope: false,
      },
      PIPELINE_ACTOR,
      { lane: "news", profile: { jurisdiction: row.country, language: row.language } },
    );
    if (!created.created) throw Object.assign(new Error("duplicate"), { code: "duplicate" });
    row.source_id = id;
    await remember(row, created.source as unknown as SourceRecord, (await readSource(id))?.permission_version ?? null);
  }
  // The same read decides ownership and supplies the version updateSource checks, so a person's change in between fails it.
  const source = await ownSource(row);
  if (!source) throw Object.assign(new Error("released"), { code: "released" });
  const changed = sha256(stableJson([source.kind, source.config])) !== sha256(stableJson([attempt.kind, attempt.config]));
  // The probe has just read this host: start the preview when its pacing allows, so it is not deferred.
  await waitShortly(await hostReadyAt(url), Date.now() + 20_000);
  const preview = await requestSourcePreview(id, changed ? { config: attempt.config } : {}, PIPELINE_ACTOR, { inline: true });
  let deferredUntil: Date | undefined;
  const result = await runSourcePreview(String(preview.preview_id), async (draft) => {
    const r = await previewSource(draft);
    if ("status" in r && r.status === "deferred") deferredUntil = new Date(r.retryAt);
    return r;
  }).catch((error) => {
    // A deferred preview is a failed one; a new one can be requested a minute later (requestSourcePreview).
    if (deferredUntil)
      throw Object.assign(new Error("deferred"), { code: "deferred", retryAt: new Date(Math.max(deferredUntil.getTime(), Date.now() + 65_000)) });
    throw error;
  });
  const saved = (await sourcePreviewState(id)).previews.find((p) => Number(p.id) === Number(preview.preview_id));
  if (!result?.count || saved?.status !== "succeeded" || (changed && !saved.draft_id)) throw Object.assign(new Error("preview"), { code: "blocked_intake" });
  const after = await pipelineWrite(
    row,
    source,
    {
      version: source.version,
      // A repaired editorial source keeps its standing; only its configuration changes.
      patch: repair
        ? { enabled: true }
        : { enabled: true, participation_mode: "isolated", ...(row.hint.owner_entity_id ? { owner_entity_id: row.hint.owner_entity_id } : {}) },
      preview_id: Number(preview.preview_id),
      ...(changed ? { config_command: "activate_draft" as const, draft_id: Number(saved.draft_id) } : {}),
      reason: repair ? "信源流水线：原配置连续失败，重新探测与预览通过，换用新配置。" : "信源流水线：探测与预览通过，隔离试运行（只采集，不调模型、不公开）。",
    },
    {
      enabled: true,
      ...(repair ? {} : { participation_mode: "isolated", ...(row.hint.owner_entity_id ? { owner_entity_id: row.hint.owner_entity_id } : {}) }),
      ...(changed ? { kind: attempt.kind, config: attempt.config } : {}),
    },
  );
  if (!after) throw Object.assign(new Error("not activated"), { code: "blocked_intake" });
  if (repair)
    await sql`UPDATE sources.source_candidates SET reason='repaired',lease_until=NULL,
      last_probe=coalesce(last_probe,'{}'::jsonb)||${sql.json(probe as never)},updated_at=now() WHERE id=${row.id}`;
  else
    await sql`UPDATE sources.source_candidates SET state='trial',reason=NULL,trial_started_at=now(),
      lease_until=NULL,last_probe=${sql.json(probe as never)},updated_at=now() WHERE id=${row.id}`;
  return id;
}

const autoId = (row: Row) => `auto-${row.country.toLowerCase()}-${row.id.slice(1, 11)}`;

/**
 * A tick that stopped right after createSource left the candidate's own source unlinked. Link it back only with proof
 * that this pipeline created it for this candidate (its id, a pipeline `source.create` row) and that nobody else has
 * touched it; anything else stays unlinked and the duplicate check treats it like any other existing source.
 */
async function adoptOrphan(row: Row): Promise<void> {
  if (row.source_id) return;
  const orphan = await readSource(autoId(row));
  if (!orphan || orphan.archived_at) return;
  const history = await recentAudit(orphan.id);
  if (!history.some((h) => h.action === "source.create" && h.actor === PIPELINE_ACTOR)) return;
  if (!history.every((h) => h.actor === PIPELINE_ACTOR)) return;
  await remember(row, orphan, orphan.permission_version);
}

/** The id of a live source (any kind) that already reads this entry page or feed. */
async function existingSource(attempt: Attempt, entry: string): Promise<string | null> {
  const wanted = new Set([sourceIdentity(attempt.config), sourceIdentity({ url: entry })].filter(Boolean));
  const same = await findDuplicateSource(attempt.kind, attempt.config);
  if (same) return same.id;
  const rows = await sql<{ id: string; config: Record<string, unknown> }[]>`SELECT id,config FROM sources WHERE archived_at IS NULL`;
  return rows.find((r) => wanted.has(sourceIdentity(r.config)))?.id ?? null;
}

/** Probes up to `limit` due candidates; in "trial" and "on" mode a passing one starts its trial. */
export async function probeDueCandidates(limit: number, deps: PipelineDeps = {}) {
  const now = deps.now?.() ?? Date.now();
  const rows = await sql<Row[]>`UPDATE sources.source_candidates SET lease_until=now()+interval '15 minutes'
    WHERE id IN (SELECT id FROM sources.source_candidates WHERE state IN ('pending','parked') AND next_probe_at<=now()
      AND (lease_until IS NULL OR lease_until<now()) ORDER BY state DESC, next_probe_at, id LIMIT ${limit} FOR UPDATE SKIP LOCKED)
    RETURNING *`;
  const outcomes: Record<string, number> = {};
  const preview: Preview = deps.preview ?? ((draft) => previewSource(draft) as ReturnType<Preview>);
  // Host pacing defers the second request to a site by a few seconds; inside the tick's budget we wait for it, so one
  // candidate finishes in one tick. Longer waits (robots retry, 429) leave it pending until its retry time.
  const deadline = Date.now() + TICK_BUDGET_MS;
  for (const row of rows) {
    let status = "deferred";
    for (let round = 0; round < 8 && status === "deferred"; round++) {
      const { status: next, retryAt } = await probeOnce(row, preview, deps, now);
      status = next;
      if (status !== "deferred") break;
      if (!(await waitShortly(retryAt, deadline))) {
        await park(row, "deferred", { retryAt }, now);
        break;
      }
    }
    outcomes[status] = (outcomes[status] ?? 0) + 1;
  }
  return outcomes;
}

const TICK_BUDGET_MS = 5 * 60_000;
async function waitShortly(at: Date | undefined, deadline: number): Promise<boolean> {
  const wait = at ? at.getTime() - Date.now() : Number.POSITIVE_INFINITY;
  if (wait > 15_000 || Date.now() + wait > deadline) return false;
  await delay(Math.max(wait, 0) + 50);
  return true;
}

async function probeOnce(row: Row, preview: Preview, deps: PipelineDeps, now: number): Promise<{ status: string; retryAt?: Date }> {
  // A candidate back from parked or re-imported may already have a source that a person has since taken over.
  await adoptOrphan(row);
  let kind: Attempt["kind"] | undefined;
  if (row.source_id) {
    const own = await ownSource(row);
    if (!own) {
      await release(row);
      return { status: "released" };
    }
    kind = own.kind;
  }
  const candidate = { ...row, url: entryUrl(row), hint: row.hint as never, kind };
  const outcome = await (deps.probe ?? ((c, p) => probeCandidate(c, p, now)))(candidate, preview).catch(
    () => ({ ok: false, reason: "unreachable", tried: [] }) as ProbeOutcome,
  );
  if (!outcome.ok && outcome.reason === "deferred") return { status: "deferred", retryAt: outcome.retryAt };
  const record = { at: new Date(now).toISOString(), tried: outcome.tried, ...("metrics" in outcome ? { metrics: outcome.metrics } : {}) };
  if (!outcome.ok) {
    await park(row, outcome.reason, { probe: record }, now);
    return { status: outcome.reason };
  }
  const duplicate = row.source_id ? null : await existingSource(outcome.attempt, entryUrl(row));
  if (duplicate) {
    await park(row, "duplicate", { probe: { ...record, duplicate } }, now);
    return { status: "duplicate" };
  }
  try {
    await startTrial(row, outcome.attempt, { ...record, origin: outcome.attempt.origin, filtered: outcome.filtered });
    return { status: "trial" };
  } catch (error) {
    const { code, retryAt } = error as { code?: string; retryAt?: Date };
    if (code === "deferred") {
      // The source row exists now (paused); the next round previews it again.
      return { status: "deferred", retryAt };
    }
    if (code === "released") {
      await release(row);
      return { status: "released" };
    }
    const status = code === "duplicate" ? "duplicate" : "blocked_intake";
    await park(row, status, { probe: record }, now);
    return { status };
  }
}

type TrialStats = { runs: number; ok: number; new_items: number; dated: number; days: number; per_day: number };
/** The last seven days of a source, read through the bounded evidence queries of the owning components. */
async function recentStats(sourceIds: string[], startedAt: Map<string, Date>): Promise<Map<string, TrialStats>> {
  const [fetches, materials] = await Promise.all([sourceTargetFetchEvidence(sourceIds), sourceTargetMaterialEvidence(sourceIds)]);
  return new Map(
    sourceIds.map((id) => {
      const f = fetches.find((r) => r.source_id === id),
        m = materials.find((r) => r.source_id === id);
      const days = Math.max(0, (Date.now() - (startedAt.get(id)?.getTime() ?? Date.now())) / 86400_000);
      const stats = { runs: (f?.ok ?? 0) + (f?.failed ?? 0), ok: f?.ok ?? 0, new_items: m?.recent ?? 0, dated: m?.recent_dated ?? 0, days };
      return [id, { ...stats, per_day: stats.new_items / 7 }];
    }),
  );
}

/** Why a trial cannot become editorial yet ("wait" while it is young), or null when it delivered. */
export function trialVerdict(s: TrialStats): "wait" | "unstable" | "silent" | "undated" | null {
  const t = SOURCE_PIPELINE.trial;
  if (s.days < t.minDays) return "wait";
  if (s.runs < t.minRuns) return s.days >= t.maxDays ? "unstable" : "wait";
  if (s.ok / s.runs < t.minSuccessShare) return "unstable";
  if (s.new_items < t.minNewItems) return s.days >= t.maxDays ? "silent" : "wait";
  if (s.dated / s.new_items < t.minDatedShare) return "undated";
  return null;
}

type OwnedSource = {
  id: string;
  record: Record<string, unknown>;
  kind: Attempt["kind"];
  config: Record<string, unknown>;
  participation_mode: string;
  version: string;
  permission_version: unknown;
};
type SourceRecord = Record<string, unknown> & { id: string; updated_at: Date | string };

/** The source with the version of its current permission (a number, as the fingerprint has always held it). */
async function readSource(id: string) {
  const [source] = await sql<(SourceRecord & { permission_version: number | null })[]>`SELECT s.*,p.permission_version::float8 AS permission_version
    FROM sources s LEFT JOIN sources.source_policy_current p ON p.source_id=s.id WHERE s.id=${id}`;
  return source;
}

/** How many of a source's latest audit rows are read, newest first. */
const HISTORY_WINDOW = 20;
async function recentAudit(id: string) {
  return sql<{ created_at: Date; actor: string; action: string }[]>`SELECT created_at,actor,action FROM audit_log
    WHERE subject=${`source:${id}`} ORDER BY created_at DESC LIMIT ${HISTORY_WINDOW}`;
}

/** What a person controls on a source; collection bookkeeping (health, cursor, interval, updated_at) is left out. */
function fingerprintOf(s: Record<string, unknown>, permissionVersion: unknown): string {
  return sha256(
    stableJson([
      s.enabled,
      s.participation_mode,
      s.kind,
      s.config,
      s.tier,
      s.first_party,
      s.owner_entity_id ?? null,
      s.name,
      s.tags,
      s.site_fulltext,
      s.syndicate_fulltext,
      s.lane,
      s.jurisdiction ?? null,
      s.language ?? null,
      s.interval_pinned ?? false,
      !!s.archived_at,
      permissionVersion ?? null,
    ]),
  );
}

/** Links the candidate to its source and records the source exactly as the pipeline's own write committed it. */
async function remember(row: Row, committed: SourceRecord, permissionVersion: unknown, db: Db = sql) {
  row.source_id = committed.id;
  row.source_fingerprint = fingerprintOf(committed, permissionVersion);
  row.source_seen_at = new Date(committed.updated_at);
  row.pending_fingerprint = row.pending_at = null;
  await db`UPDATE sources.source_candidates SET source_id=${committed.id},source_fingerprint=${row.source_fingerprint},
    source_seen_at=${row.source_seen_at},pending_fingerprint=NULL,pending_at=NULL,updated_at=now() WHERE id=${row.id}`;
}

/**
 * A versioned change by the pipeline through the audited updateSource. The fingerprint the change will leave is saved
 * first, so a stop between the source commit and saving the candidate is recognised as the pipeline's own write (see
 * ownSource), not taken for a person's. Returns the committed source, or null when the source changed since it was read.
 */
async function pipelineWrite(
  row: Row,
  source: OwnedSource,
  input: Parameters<typeof updateSource>[1],
  expected: Record<string, unknown>,
): Promise<SourceRecord | null> {
  const pending = fingerprintOf({ ...source.record, ...expected }, source.permission_version);
  await sql`UPDATE sources.source_candidates SET pending_fingerprint=${pending},pending_at=now() WHERE id=${row.id}`;
  let after: Awaited<ReturnType<typeof updateSource>> = null;
  try {
    after = await updateSource(source.id, input, PIPELINE_ACTOR);
  } catch (error) {
    // Only a version or state conflict (a person's change in between) is an answer; anything else is a fault.
    if (!(error instanceof Conflict)) {
      await sql`UPDATE sources.source_candidates SET pending_fingerprint=NULL,pending_at=NULL WHERE id=${row.id}`;
      throw error;
    }
  }
  if (!after || "pending_config" in after) {
    await sql`UPDATE sources.source_candidates SET pending_fingerprint=NULL,pending_at=NULL WHERE id=${row.id}`;
    return null;
  }
  await remember(row, after as unknown as SourceRecord, source.permission_version);
  return after as unknown as SourceRecord;
}

/**
 * The candidate's source while only the pipeline has acted on it, with the version to write against; null once anyone
 * else changed, paused, archived or re-licensed it. A source is the pipeline's only when all hold:
 * - it still matches what the pipeline's last write committed (catches any lasting change, audited or not, however old);
 * - its recent audit rows are all the pipeline's, and they reach back to that write (if more rows came since than the
 *   window shows, a person's change cannot be ruled out, so the pipeline lets go: this covers a change set back later).
 * A change after this read makes the versioned updateSource fail, so the pipeline never writes over it.
 */
async function ownSource(row: Row): Promise<OwnedSource | null> {
  const source = await readSource(row.source_id!);
  if (!source || source.archived_at) return null;
  const now = fingerprintOf(source, source.permission_version);
  if (row.source_fingerprint && now !== row.source_fingerprint) {
    // The pipeline's own write that committed before its candidate was saved: adopt it, dated when the write began.
    if (!row.pending_fingerprint || now !== row.pending_fingerprint) return null;
    row.source_fingerprint = now;
    row.source_seen_at = row.pending_at;
    row.pending_fingerprint = row.pending_at = null;
    await sql`UPDATE sources.source_candidates SET source_fingerprint=${now},source_seen_at=${row.source_seen_at},
      pending_fingerprint=NULL,pending_at=NULL WHERE id=${row.id}`;
  }
  const history = await recentAudit(source.id);
  const person = history.some(
    (h) => h.actor !== PIPELINE_ACTOR && ["source.update", "source.archive", "source.permission", "source.config.activate"].includes(String(h.action)),
  );
  if (person) return null;
  const oldest = history.at(-1)?.created_at;
  if (history.length >= HISTORY_WINDOW && (!row.source_seen_at || !oldest || new Date(oldest) > row.source_seen_at)) return null;
  return {
    id: source.id,
    record: source,
    kind: source.kind as Attempt["kind"],
    config: source.config as Record<string, unknown>,
    participation_mode: String(source.participation_mode),
    version: new Date(source.updated_at).toISOString(),
    permission_version: source.permission_version,
  };
}

async function release(row: Row) {
  await sql`UPDATE sources.source_candidates SET state='released',decided_at=now(),lease_until=NULL,updated_at=now() WHERE id=${row.id}`;
}

/** A versioned change by the pipeline; false when the source changed since it was read (the next tick looks again). */
async function setSource(row: Row, source: OwnedSource, patch: Record<string, unknown>, reason: string): Promise<boolean> {
  return !!(await pipelineWrite(row, source, { version: source.version, patch, reason }, patch));
}

/**
 * Judges trials; in "on" mode promotes within the daily caps, most official publishers first. Also finishes promotions
 * a stopped tick left half done, and keeps each promoted source's items-a-day estimate at what it actually collects.
 */
export async function reviewTrials(mode: PipelineMode) {
  const rows = await sql<(Row & { promoted_per_day: number | null })[]>`SELECT * FROM sources.source_candidates
    WHERE state IN ('trial','promoted') AND source_id IS NOT NULL ORDER BY trial_started_at`;
  const stats = rows.length
    ? await recentStats(
        rows.map((r) => r.source_id!),
        new Map(rows.map((r) => [r.source_id!, r.trial_started_at ?? new Date()])),
      )
    : new Map<string, TrialStats>();
  const out: Record<string, number> = {};
  const count = (key: string) => (out[key] = (out[key] ?? 0) + 1);
  const ready: { row: Row; source: OwnedSource; stats: TrialStats }[] = [];
  for (const row of rows) {
    const s = stats.get(row.source_id!)!;
    if (row.state === "promoted") {
      // A promoted source a person paused or changed is theirs: it leaves the pipeline and its budget (today's count of
      // promotions keeps it).
      if (!(await ownSource(row))) {
        await release(row);
        count("released");
        continue;
      }
      // The promotion budget follows what promoted sources actually bring in.
      if (Math.abs(s.per_day - (row.promoted_per_day ?? 0)) >= 0.5)
        await sql`UPDATE sources.source_candidates SET promoted_per_day=${s.per_day} WHERE id=${row.id} AND state='promoted'`;
      continue;
    }
    const verdict = trialVerdict(s);
    if (verdict === "wait") continue;
    // Checked only when the pipeline is about to act: a person's change ends its say over the source.
    const source = await ownSource(row);
    if (!source) {
      await release(row);
      count("released");
      continue;
    }
    if (!verdict) {
      ready.push({ row, source, stats: s });
      continue;
    }
    if (!(await setSource(row, source, { enabled: false }, `信源流水线：试运行未达标（${verdict}），停用；目录条目修改后会重新探测。`))) {
      count("changed");
      continue;
    }
    await sql`UPDATE sources.source_candidates SET state='rejected',reason=${verdict},decided_at=now(),updated_at=now(),
      last_probe=coalesce(last_probe,'{}'::jsonb)||${sql.json({ trial: s } as never)} WHERE id=${row.id} AND state='trial'`;
    count(verdict);
  }
  ready.sort((a, b) => PUBLISHER_DEFAULTS[a.row.publisher].rank - PUBLISHER_DEFAULTS[b.row.publisher].rank || b.stats.per_day - a.stats.per_day);
  for (const { row, source, stats: s } of ready) count(mode === "on" ? await promote(row, source, s) : "waiting");
  return out;
}

class PromotionHeld extends Error {}

/**
 * Promotes one trial in a single transaction: the news-processing pause (held against pause writers, as every runtime
 * writer does), the switch (its settings row locked, so a switch change waits for or follows this commit), today's caps
 * (serialized across ticks), the candidate, the source change with its audit and republication queue (updateSource in
 * this transaction) and the candidate's fingerprint commit together or not at all. Returns "promoted", "waiting"
 * (switch, pause or caps), "changed" (the source changed since it was read) or "gone" (another tick took it).
 */
async function promote(row: Row, source: OwnedSource, s: TrialStats): Promise<"promoted" | "waiting" | "changed" | "gone"> {
  const { maxPerDay, maxItemsPerDay } = SOURCE_PIPELINE.promotion;
  // The day starts at midnight in Beijing (UTC+8, no daylight saving).
  const beijing = 8 * 3600_000,
    dayStart = new Date(Math.floor((Date.now() + beijing) / 86400_000) * 86400_000 - beijing);
  try {
    return await sql.begin(async (tx) => {
      await requireRuntimeRunning("news", ["processing"], tx).catch((error) => {
        throw error instanceof RuntimeControlPaused ? new PromotionHeld() : error;
      });
      const [mode] = await tx<{ value: unknown }[]>`SELECT value FROM settings WHERE key='sources.pipeline' FOR UPDATE`;
      if (mode?.value !== "on") throw new PromotionHeld();
      await tx`SELECT pg_advisory_xact_lock(hashtext('sources.pipeline.promotion'))`;
      const [used] = await tx<{ today: number; per_day: number }[]>`SELECT count(*) FILTER (WHERE promoted_at >= ${dayStart})::int AS today,
        coalesce(sum(promoted_per_day) FILTER (WHERE state='promoted'),0)::float8 AS per_day FROM sources.source_candidates`;
      if (used!.today >= maxPerDay || used!.per_day + s.per_day > maxItemsPerDay) throw new PromotionHeld();
      const taken = await tx`UPDATE sources.source_candidates SET state='promoted',reason=NULL,decided_at=now(),promoted_at=now(),
        promoted_per_day=${s.per_day},updated_at=now(),last_probe=coalesce(last_probe,'{}'::jsonb)||${tx.json({ trial: s } as never)}
        WHERE id=${row.id} AND state='trial' RETURNING id`;
      if (!taken.length) return "gone" as const;
      let after: Awaited<ReturnType<typeof updateSource>> = null;
      try {
        after = await tx.savepoint((sp) =>
          updateSource(
            source.id,
            {
              version: source.version,
              patch: { participation_mode: "editorial" },
              reason: "信源流水线：试运行达标（稳定、有日期、有矿业内容），转为正式资讯来源。",
            },
            PIPELINE_ACTOR,
            undefined,
            sp,
          ),
        );
      } catch (error) {
        if (!(error instanceof Conflict)) throw error;
      }
      if (!after || "pending_config" in after) throw new SourceChanged();
      await remember(row, after as unknown as SourceRecord, source.permission_version, tx);
      return "promoted" as const;
    });
  } catch (error) {
    if (error instanceof PromotionHeld) return "waiting";
    if (error instanceof SourceChanged) return "changed";
    throw error;
  }
}
class SourceChanged extends Error {}

/** Pipeline sources that keep failing get a fresh probe; when nothing works for a week they are paused. */
export async function repairRunning(deps: PipelineDeps = {}) {
  const { failingDays, pauseAfterDays } = SOURCE_PIPELINE.repair;
  const rows = await sql<(Row & { last_ok_at: Date | null; created: Date })[]>`
    SELECT c.*, s.last_ok_at, s.created_at AS created FROM sources.source_candidates c JOIN sources s ON s.id=c.source_id
    WHERE c.state IN ('trial','promoted') AND s.enabled AND s.health='failing'
      AND coalesce(s.last_ok_at,s.created_at) < now()-make_interval(days=>${failingDays})
      AND (c.lease_until IS NULL OR c.lease_until<now())`;
  const out: Record<string, number> = {};
  const preview: Preview = deps.preview ?? ((draft) => previewSource(draft) as ReturnType<Preview>);
  for (const row of rows) {
    // Only the tick whose claim returns the row repairs it.
    const [leased] = await sql`UPDATE sources.source_candidates SET lease_until=now()+interval '1 day'
      WHERE id=${row.id} AND state IN ('trial','promoted') AND (lease_until IS NULL OR lease_until<now()) RETURNING id`;
    if (!leased) continue;
    const own = await ownSource(row);
    if (!own) {
      await release(row);
      out.released = (out.released ?? 0) + 1;
      continue;
    }
    // The engine previews and activates a new configuration of the source's own kind only, so look for that kind.
    const outcome = await (deps.probe ?? ((c, p) => probeCandidate(c, p)))({ ...row, url: entryUrl(row), kind: own.kind }, preview).catch(() => null);
    if (outcome?.ok) {
      try {
        await startTrial(row, outcome.attempt, { at: new Date().toISOString(), repaired: true, origin: outcome.attempt.origin }, true);
        out.repaired = (out.repaired ?? 0) + 1;
        continue;
      } catch {
        /* falls through to the pause rule */
      }
    }
    const since = row.last_ok_at ?? row.created;
    if (Date.now() - since.getTime() >= pauseAfterDays * 86400_000) {
      // Read again: a successful-looking repair attempt above may have changed the version.
      const current = await ownSource(row);
      if (!current || !(await setSource(row, current, { enabled: false }, "信源流水线：连续失败一周、重新探测也没有可用配置，暂停；之后按计划重新探测。"))) {
        if (!current) await release(row);
        out[current ? "changed" : "released"] = (out[current ? "changed" : "released"] ?? 0) + 1;
        continue;
      }
      await park(row, "broken");
      out.paused = (out.paused ?? 0) + 1;
    } else out.still_failing = (out.still_failing ?? 0) + 1;
  }
  return out;
}

/** One worker tick (cron sources.pipeline). Nothing happens while the setting is off. */
export async function runSourcePipeline(deps: PipelineDeps = {}) {
  const mode = await pipelineMode();
  if (mode === "off") return { mode };
  if (!sourceCollectionEnabled("news") || (await runtimeControlSnapshot("news", ["collection"])).paused) return { mode, skipped: "news_collection_off" };
  const probed = await probeDueCandidates(SOURCE_PIPELINE.probesPerTick, deps);
  const trials = await reviewTrials(mode);
  const repairs = await repairRunning(deps);
  return { mode, probed, trials, repairs };
}

/** Counts by country and state, and the reasons candidates are parked; for the weekly report and the CLI. */
export async function sourcePipelineReport() {
  const byState = await sql<{ country: string; state: string; reason: string | null; n: number }[]>`
    SELECT country,state,reason,count(*)::int AS n FROM sources.source_candidates GROUP BY 1,2,3 ORDER BY 1,2,3`;
  const coverage = await sql<{ country: string; region: string; publisher: string; trial: number; promoted: number }[]>`
    SELECT country,region,publisher,count(*) FILTER(WHERE state='trial')::int AS trial,count(*) FILTER(WHERE state='promoted')::int AS promoted
    FROM sources.source_candidates GROUP BY 1,2,3 ORDER BY 1,2,3`;
  return { mode: await pipelineMode(), byState, coverage };
}

const REASON_ZH: Record<string, string> = {
  no_config: "需要人工写采集配置",
  unreachable: "打不开",
  challenge: "有人机验证",
  robots_disallowed: "robots 禁止",
  stale: "久未更新",
  too_few_items: "条目太少",
  off_topic: "与矿业无关",
  duplicate: "已有同一信源",
  broken: "坏了已暂停",
  blocked_intake: "预览未通过",
};
/** One line for the weekly source report; null while the pipeline is off. */
export async function pipelineWeeklyLine(since: Date): Promise<string | null> {
  if ((await pipelineMode()) === "off") return null;
  const [row] = await sql<{ total: number; trial: number; promoted: number; promoted_week: number; parked: number }[]>`SELECT count(*)::int AS total,
    count(*) FILTER(WHERE state='trial')::int AS trial, count(*) FILTER(WHERE state='promoted')::int AS promoted,
    count(*) FILTER(WHERE state='promoted' AND decided_at>=${since})::int AS promoted_week, count(*) FILTER(WHERE state='parked')::int AS parked
    FROM sources.source_candidates`;
  const reasons = await sql<{ reason: string; n: number }[]>`SELECT reason,count(*)::int AS n FROM sources.source_candidates
    WHERE state='parked' GROUP BY reason ORDER BY n DESC LIMIT 3`;
  const why = reasons.map((r) => `${REASON_ZH[r.reason] ?? r.reason} ${r.n}`).join("、");
  return `信源流水线：候选 ${row!.total} 个，试运行 ${row!.trial} 个，已转正 ${row!.promoted} 个（本周 ${row!.promoted_week} 个）；未通过探测 ${row!.parked} 个${why ? `（${why}）` : ""}`;
}

const CANDIDATE_STATES = ["pending", "trial", "promoted", "parked", "rejected", "released", "retired"] as const;
type CandidateState = (typeof CANDIDATE_STATES)[number];
/** Why a candidate is parked or a trial was rejected, in the Owner's words. */
function candidateReasonZh(reason: string | null): string {
  if (!reason) return "未写原因";
  return REASON_ZH[reason] ?? { unstable: "试运行不稳定", silent: "试运行没有新内容", undated: "试运行缺发布时间" }[reason] ?? reason;
}

/**
 * 运维总览's source part (TASK-0776): the news sources running now by use and fetch health, the same per country next to
 * that country's candidates, and where the pipeline stands. Counts only; the source list has the detail.
 */
export async function sourceStandings(now = Date.now()) {
  const weekAgo = new Date(now - 7 * 86400_000);
  const [running, candidates, decided, mode] = await Promise.all([
    sql<{ jurisdiction: string | null; mode: string; health: string; n: number }[]>`
      SELECT jurisdiction,participation_mode AS mode,health,count(*)::int AS n
      FROM sources WHERE enabled AND lane='news' AND archived_at IS NULL AND kind NOT IN ('external','mp_account')
      GROUP BY 1,2,3`,
    sql<{ country: string; state: CandidateState; reason: string | null; n: number }[]>`
      SELECT country,state,reason,count(*)::int AS n FROM sources.source_candidates GROUP BY 1,2,3`,
    // A promotion stays counted after a person takes the source over (released keeps promoted_at, not decided_at).
    sql<{ promoted: number; rejected: number }[]>`
      SELECT count(*) FILTER(WHERE promoted_at>=${weekAgo})::int AS promoted,
        count(*) FILTER(WHERE state='rejected' AND decided_at>=${weekAgo})::int AS rejected
      FROM sources.source_candidates`,
    pipelineMode(),
  ]);
  const uses = { editorial: 0, hot_signal: 0, isolated: 0 };
  const health = { ok: 0, failing: 0, other: 0 };
  type Country = { country: string | null; running: number; ok: number; failing: number; trial: number; pending: number; parked: number };
  const countries = new Map<string | null, Country>();
  const country = (code: string | null) => {
    const row = countries.get(code) ?? { country: code, running: 0, ok: 0, failing: 0, trial: 0, pending: 0, parked: 0 };
    countries.set(code, row);
    return row;
  };
  for (const r of running) {
    if (r.mode in uses) uses[r.mode as keyof typeof uses] += r.n;
    // A province (AR-A) counts under its country.
    const c = country(r.jurisdiction?.split("-")[0] || null);
    // Isolated sources are collected but never judged or shown: they count as trials, not as running sources.
    if (r.mode === "isolated") {
      c.trial += r.n;
      continue;
    }
    c.running += r.n;
    const fetch = r.health === "ok" ? "ok" : r.health === "failing" ? "failing" : "other";
    health[fetch] += r.n;
    if (fetch === "ok") c.ok += r.n;
    if (fetch === "failing") c.failing += r.n;
  }
  const states = Object.fromEntries(CANDIDATE_STATES.map((s) => [s, 0])) as Record<CandidateState, number>;
  const parked = new Map<string, number>();
  for (const r of candidates) {
    states[r.state] += r.n;
    if (r.state === "pending") country(r.country).pending += r.n;
    if (r.state === "parked") {
      country(r.country).parked += r.n;
      const why = candidateReasonZh(r.reason);
      parked.set(why, (parked.get(why) ?? 0) + r.n);
    }
  }
  const week = decided[0]!;
  return {
    uses,
    health,
    countries: [...countries.values()].sort((a, b) => b.running - a.running || b.trial - a.trial || b.pending + b.parked - a.pending - a.parked),
    pipeline: {
      mode,
      states,
      parked_reasons: [...parked].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count),
      promoted_week: week.promoted,
      rejected_week: week.rejected,
    },
  };
}
