import { saveSourceDraft, requireSuccessfulSourcePreview } from "./source-previews.ts";
export {
  recoverSourcePreviews,
  sourcePreviewLane,
  requestSourcePreview,
  runSourcePreview,
  sourcePreviewState,
  SOURCE_PREVIEW_QUEUE,
} from "./source-previews.ts";
import { requireRuntimeRunning } from "../operations/lane-controls.ts";
// Source administration (F18): list, detail, preview (fetch without storing), edit, create with
// duplicate checks, pause/resume and manual collection. Every change is audited.
import { z } from "zod";
import { sql, type Db, type Tx } from "../db.ts";
import { QUEUES } from "../jobs/queue.ts";
import { enqueueJob as enqueue } from "../jobs/module-queues.ts";
import { enqueueSourceFetch } from "../jobs/source-queues.ts";
import { republishKey, queueSourceRepublication } from "../jobs/publication.ts";
import { normalizeUrl } from "../lib/url.ts";
import { fetchJsonList } from "../sources/json-list.ts";
import { fetchRss } from "../sources/rss.ts";
import { assertSupportedConfig, sourceDateConfigHash, sourceCheckpointIdentity } from "../sources/config-keys.ts";
import type { SourceRow } from "../sources/types.ts";
import { directoryContract } from "../sources/directory-profile.ts";
import { allowed, fetchWebList } from "../sources/web-list.ts";
import { audit, requireOwner, type AdminPrincipal } from "./auth.ts";
import { serverModules } from "../modules.ts";
import { markSourceEditorialResume } from "@amp/backend/content/materials";

const kindHooks = (kind: string) => serverModules().flatMap((module) => module.sourceKinds?.[kind] ?? []);

export class Conflict extends Error {
  code = "conflict";
}

export interface SourceListFilters {
  q?: string;
  kind?: string;
  health?: string;
  enabled?: "true" | "false";
  mode?: string;
  page?: number;
  archived?: "true" | "false";
}

export async function listSources(f: SourceListFilters) {
  const page = Math.max(1, f.page ?? 1);
  const q = f.q?.trim() ? `%${f.q.trim()}%` : null;
  const rows = await sql`
    SELECT s.id, s.name, s.kind, s.tier, s.participation_mode, s.enabled, s.health, s.fail_count, s.interval_minutes,
           s.last_ok_at, s.last_fetch_at, s.last_error, s.first_party, s.next_fetch_at, s.archived_at,
           (SELECT count(*)::int FROM articles a WHERE a.source_id = s.id AND a.discovered_at > now() - interval '7 days') AS items_7d,
           (SELECT count(*)::int FROM publications p WHERE p.source_id = s.id AND p.selected AND p.discovered_at > now() - interval '30 days') AS selected_30d
    FROM sources s
    WHERE (${q}::text IS NULL OR s.name ILIKE ${q} OR s.id ILIKE ${q} OR s.config::text ILIKE ${q})
      AND (s.archived_at IS NOT NULL) = ${f.archived === "true"}
      AND (${f.kind ?? null}::text IS NULL OR s.kind = ${f.kind ?? null})
      AND (${f.health ?? null}::text IS NULL OR s.health = ${f.health ?? null})
      AND (${f.mode ?? null}::text IS NULL OR s.participation_mode = ${f.mode ?? null})
      AND (${f.enabled ?? null}::text IS NULL OR s.enabled = (${f.enabled ?? null} = 'true'))
    ORDER BY s.enabled DESC, CASE s.health WHEN 'failing' THEN 0 WHEN 'degraded' THEN 1 ELSE 2 END, s.name
    LIMIT 100 OFFSET ${(page - 1) * 100}`;
  const [totals] = await sql<{ total: number; enabled: number; failing: number; degraded: number; archived: number }[]>`
    SELECT count(*) FILTER (WHERE archived_at IS NULL)::int AS total, count(*) FILTER (WHERE enabled)::int AS enabled,
           count(*) FILTER (WHERE archived_at IS NOT NULL)::int AS archived,
           count(*) FILTER (WHERE health = 'failing')::int AS failing, count(*) FILTER (WHERE health = 'degraded')::int AS degraded
    FROM sources`;
  return { page, rows, totals };
}

export async function sourceDetail(id: string) {
  const [source] = await sql`SELECT * FROM sources WHERE id = ${id}`;
  if (!source) return null;
  const runs =
    await sql`SELECT id, started_at, finished_at, status, found_count, new_count, error, detail FROM fetch_runs WHERE source_id = ${id} ORDER BY started_at DESC LIMIT 30`;
  const items = await sql`
    SELECT a.id, a.title, a.url, a.discovered_at, a.published_at, a.processing_state, p.selected, p.visibility, p.title AS title_zh
    FROM articles a LEFT JOIN publications p ON p.article_id = a.id WHERE a.source_id = ${id} ORDER BY a.discovered_at DESC LIMIT 30`;
  const [stats] = await sql`
    SELECT count(*)::int AS total, count(*) FILTER (WHERE a.discovered_at > now() - interval '7 days')::int AS last7d,
           (SELECT count(*)::int FROM publications p WHERE p.source_id = ${id} AND p.selected) AS selected
    FROM articles a WHERE a.source_id = ${id}`;
  const history =
    await sql`SELECT created_at, actor, action, reason, before, after FROM audit_log WHERE subject = ${`source:${id}`} ORDER BY created_at DESC LIMIT 20`;
  const [republish] = await sql<{ value: Record<string, unknown> }[]>`SELECT value FROM settings WHERE key = ${republishKey(id)}`;
  return { source, permission: await readCurrentSourcePolicy(id), runs, items, stats, history, republish: republish?.value ?? null };
}

/** Fetches a source (saved or draft) and returns what its list has and the first of what it would collect, without storing anything. */
async function previewSourceUnpaced(draft: Pick<SourceRow, "id" | "kind" | "config"> & Partial<SourceRow>) {
  const source = { name: draft.id, enabled: true, cursor: null, tier: "T2", participation_mode: "editorial", ...draft } as SourceRow;
  assertSupportedConfig(source.kind, source.config);
  const started = Date.now();
  let candidates;
  if (source.kind === "rss") candidates = (await fetchRss(source, { force: true })).candidates;
  else if (source.kind === "web_list") candidates = await fetchWebList(source);
  else if (source.kind === "json_list") candidates = await fetchJsonList(source);
  else throw new Error(`preview is not available for ${source.kind} sources`);
  return {
    ms: Date.now() - started,
    count: candidates.length,
    items: candidates
      .filter(({ url }) => allowed(url, source))
      .slice(0, 20)
      .map((c) => ({ title: c.title, url: c.url, publishedAt: c.publishedAt?.toISOString() ?? null, excerpt: (c.excerpt ?? c.bodyText ?? "").slice(0, 200) })),
  };
}

const EDITABLE = z
  .object({
    name: z.string().min(1).max(200),
    enabled: z.boolean(),
    interval_minutes: z.number().int().min(1).max(1440),
    tier: z.enum(["T1", "T1_5", "T2", "EXCLUDE_MP"]),
    participation_mode: z.enum(["editorial", "hot_signal", "isolated"]),
    first_party: z.boolean(),
    owner_entity_id: z.string().max(120).nullable(),
    site_fulltext: z.boolean(),
    syndicate_fulltext: z.boolean(),
    tags: z.array(z.string().max(60)).max(30),
    config: z.record(z.string(), z.unknown()),
  })
  .partial()
  .strict();

/**
 * identityQueryParams decides how this source's articles are identified, so it is fixed when the source is created
 * (TASK-0749): changed later, articles already stored, or a collection run still using the old config, would come back
 * under other identities, as duplicates without their manual decisions. A frozen field leaves no such window.
 */
function refuseIdentityChange(before: Record<string, unknown>, after: Record<string, unknown>): void {
  if (stableJson(before.identityQueryParams ?? null) !== stableJson(after.identityQueryParams ?? null))
    throw new Conflict("“区分文章的参数”只能在新建信源时设置，之后不能修改：修改会让同一篇稿件的身份改变，产生重复稿件，并与已有的人工决定脱钩。");
}

/**
 * With `within`, the change (version check, audit, republication queue) runs inside the caller's transaction and commits
 * or rolls back with the caller's other writes (the source pipeline's promotion, TASK-0770).
 */
export async function updateSource(
  id: string,
  input: { patch: unknown; version: string; reason?: string; config_command?: "activate_draft"; draft_id?: number; preview_id?: number },
  actor: string,
  principal?: AdminPrincipal,
  within?: Tx,
) {
  const patch = EDITABLE.parse(input.patch);
  const begin = <T>(run: (tx: Tx) => Promise<T>) => (within ? run(within) : sql.begin(run));
  return begin(async (tx) => {
    if (principal) await requireOwner(principal, tx);
    await tx`SELECT pg_advisory_xact_lock(23621, hashtext(${id}))`;
    const [before] = await tx`SELECT * FROM sources WHERE id = ${id} FOR UPDATE`;
    if (!before) return null;
    if (before.archived_at) throw new Conflict("信源已归档，不能恢复或改动采集配置；如需再次采集请重新添加。");
    if (new Date(before.updated_at as Date).toISOString() !== input.version) throw new Conflict("信源已被其他操作修改，请刷新后再改");
    if (input.config_command === "activate_draft") {
      const [draft] = await tx`SELECT config FROM sources.source_config_drafts WHERE id=${input.draft_id ?? null} AND source_id=${id}`;
      if (!draft) throw new Conflict("信源配置草稿不存在");
      patch.config = draft.config as Record<string, unknown>;
      refuseIdentityChange(before.config as Record<string, unknown>, patch.config);
      const preview = await requireSuccessfulSourcePreview({ id, kind: before.kind as SourceRow["kind"], config: patch.config }, tx, input.preview_id);
      await tx`INSERT INTO sources.source_config_activations(source_id,draft_id,preview_id,config,actor)
        VALUES(${id},${input.draft_id!},${preview.id},${tx.json(patch.config as never)},${actor})`;
    } else if (patch.config && stableJson(patch.config) !== stableJson(before.config)) {
      assertSupportedConfig(before.kind as SourceRow["kind"], patch.config);
      refuseIdentityChange(before.config as Record<string, unknown>, patch.config);
      const draft = await saveSourceDraft(id, String(before.kind), patch.config, actor, tx);
      return { ...before, draft, pending_config: true };
    }
    if (patch.config) assertSupportedConfig(before.kind as SourceRow["kind"], patch.config);
    if (patch.enabled === true && !before.enabled)
      await requireSuccessfulSourcePreview(
        { id, kind: before.kind as SourceRow["kind"], config: (patch.config ?? before.config) as SourceRow["config"] },
        tx,
        input.preview_id,
      );
    if (patch.site_fulltext === true) {
      const current = await readCurrentSourcePolicy(id, tx);
      if (current?.permissions.public_original_fulltext !== "allow" || current?.permissions.public_translation !== "allow")
        throw new Conflict("当前全文用途仍被禁止、未知或尚无许可记录；重新勾选旧开关不能恢复，须正式编辑权限并填写依据");
    }
    const keys = Object.keys(patch) as Array<keyof typeof patch>;
    if (!keys.length) return before;
    if (keys.some((key) => patch[key] === undefined)) throw new Error("Undefined source values are not allowed");
    const resetCursor =
      input.config_command === "activate_draft" &&
      sourceCheckpointIdentity(before.kind as SourceRow["kind"], before.config) !== sourceCheckpointIdentity(before.kind as SourceRow["kind"], patch.config!);
    const directory = input.config_command === "activate_draft" && before.cursor && !resetCursor ? directoryContract(before as SourceRow) : null;
    const preservedCursor = directory ? { ...before.cursor, directoryCheckpointHash: directory.hash } : before.cursor;
    if (patch.enabled === true && !before.enabled) for (const hook of kindHooks(String(before.kind))) await hook.resumed?.(id, tx);
    const [after] = await tx`UPDATE sources SET
      name = CASE WHEN ${Object.hasOwn(patch, "name")} THEN ${patch.name ?? null} ELSE name END,
      enabled = CASE WHEN ${Object.hasOwn(patch, "enabled")} THEN ${patch.enabled ?? null} ELSE enabled END,
      interval_minutes = CASE WHEN ${Object.hasOwn(patch, "interval_minutes")} THEN ${patch.interval_minutes ?? null} ELSE interval_minutes END,
      -- An interval a person sets stays: the nightly tuning (adaptIntervals) skips pinned sources (TASK-0609).
      interval_pinned = interval_pinned OR ${Object.hasOwn(patch, "interval_minutes")},
      tier = CASE WHEN ${Object.hasOwn(patch, "tier")} THEN ${patch.tier ?? null} ELSE tier END,
      participation_mode = CASE WHEN ${Object.hasOwn(patch, "participation_mode")} THEN ${patch.participation_mode ?? null} ELSE participation_mode END,
      first_party = CASE WHEN ${Object.hasOwn(patch, "first_party")} THEN ${patch.first_party ?? null} ELSE first_party END,
      owner_entity_id = CASE WHEN ${Object.hasOwn(patch, "owner_entity_id")} THEN ${patch.owner_entity_id ?? null} ELSE owner_entity_id END,
      site_fulltext = CASE WHEN ${Object.hasOwn(patch, "site_fulltext")} THEN ${patch.site_fulltext ?? null} ELSE site_fulltext END,
      syndicate_fulltext = CASE WHEN ${Object.hasOwn(patch, "syndicate_fulltext")} THEN ${patch.syndicate_fulltext ?? null} ELSE syndicate_fulltext END,
      tags = CASE WHEN ${Object.hasOwn(patch, "tags")} THEN ${patch.tags ?? null}::text[] ELSE tags END,
      config = CASE WHEN ${Object.hasOwn(patch, "config")} THEN ${patch.config === undefined ? null : tx.json(patch.config as never)} ELSE config END,
      source_date_config_hash = CASE WHEN ${Object.hasOwn(patch, "config")} THEN ${patch.config ? sourceDateConfigHash(before.kind as SourceRow["kind"], patch.config) : null} ELSE source_date_config_hash END,
      updated_at = now(),
      cursor = CASE WHEN ${resetCursor} THEN NULL WHEN ${!!directory} THEN ${tx.json(preservedCursor as never)} ELSE cursor END,
      health = CASE WHEN ${patch.enabled ?? null}::boolean IS FALSE THEN 'paused' WHEN ${patch.enabled ?? null}::boolean IS TRUE AND health = 'paused' THEN 'unknown' ELSE health END,
      next_fetch_at = CASE WHEN ${patch.enabled ?? null}::boolean IS TRUE OR ${input.config_command === "activate_draft"} THEN now() ELSE next_fetch_at END
      WHERE id = ${id} RETURNING *`;
    if (patch.site_fulltext === false) {
      const current = await readCurrentSourcePolicy(id, tx);
      if (current && (current.permissions.public_original_fulltext !== "deny" || current.permissions.public_translation !== "deny"))
        await appendSourcePolicy(tx, current.permission_version, {
          ...current,
          permission_version: current.permission_version + 1,
          reviewed_by: actor,
          reviewed_at: new Date().toISOString(),
          permissions: { ...current.permissions, public_original_fulltext: "deny", public_translation: "deny" },
          evidence: [
            ...current.evidence,
            {
              kind: "owner_instruction",
              url: null,
              checked_at: new Date().toISOString(),
              valid_until: null,
              basis_zh: input.reason?.trim() || "负责人关闭站内全文展示",
              capabilities: ["public_original_fulltext", "public_translation"],
              scope: current.scope,
            },
          ],
        });
    }
    await audit(actor, "source.update", `source:${id}`, input.reason ?? null, Object.fromEntries(keys.map((k) => [k, before[k]])), patch, undefined, tx);
    if (before.lane === "news" && before.participation_mode === "hot_signal" && patch.participation_mode === "editorial")
      await markSourceEditorialResume(id, tx);
    // What public exits show for this source's articles is derived from these fields: re-derive them
    // all (in the worker) so a revoked licence or an isolated source stops on every exit.
    if (before.lane === "news" && keys.some((k) => PUBLICATION_FIELDS.includes(k) && JSON.stringify(before[k]) !== JSON.stringify(patch[k]))) {
      await queueSourceRepublication(id, actor, tx);
    }
    return after;
  });
}

/** Source fields the public projection reads (publication/rules.ts and the v1 payload). */
const PUBLICATION_FIELDS: string[] = [
  "participation_mode",
  "site_fulltext",
  "syndicate_fulltext",
  "tier",
  "name",
  "first_party",
  "owner_entity_id",
  "publisher_role",
];

/** The address a source collects from, used to find duplicates before creating one. */
export function sourceIdentity(config: Record<string, unknown>): string | null {
  const raw = (config.feedUrl ?? config.url ?? config.listUrl ?? config.endpoint ?? null) as string | null;
  if (!raw) return null;
  try {
    return normalizeUrl(String(raw).replace(/^https:\/\/r\.jina\.ai\//, "")) ?? String(raw);
  } catch {
    return String(raw);
  }
}

export async function findDuplicateSource(kind: string, config: Record<string, unknown>, db: Db = sql) {
  const identity = sourceIdentity(config);
  if (!identity) return null;
  const rows = await db<
    { id: string; kind: string; config: Record<string, unknown>; name: string }[]
  >`SELECT id, kind, config, name FROM sources WHERE kind = ${kind} AND archived_at IS NULL`;
  return rows.find((r) => sourceIdentity(r.config) === identity) ?? null;
}

/** Validate a complete seed batch before any source is created, using the same rules as the HTTP entry. */
export function validateSourceCreate(input: unknown) {
  const source = SourceCreateRequest.parse(input);
  assertSupportedConfig(source.kind, source.config);
  return source;
}

/** Where a source publishes from and in which language; null when the source is unknown, null fields when not recorded. */
export async function readSourceProfile(sourceId: string, db: Db = sql): Promise<{ jurisdiction: string | null; language: string | null } | null> {
  const [row] = await db<{ jurisdiction: string | null; language: string | null }[]>`SELECT jurisdiction, language FROM sources WHERE id = ${sourceId}`;
  return row ?? null;
}

const SourceRestoreSchema = z.strictObject({
  permission: z
    .strictObject({
      permissions: SourcePolicySchema.shape.permissions,
      evidence: SourcePolicySchema.shape.evidence,
      conditions: SourcePolicySchema.shape.conditions,
      expires_at: SourcePolicySchema.shape.expires_at,
      licence_label_zh: SourcePolicySchema.shape.licence_label_zh,
    })
    .optional(),
  owner_entity_id: z.string().max(120).nullable().optional(),
  interval_pinned: z.boolean().optional(),
});
/**
 * What an operations import brings back with a source it creates (scripts/source-catalogue.ts). Not part of the HTTP
 * entry: a person creating a source gets the default permission record and sets the rest on the source page.
 *   permission: the exported current permission, written as the source's first version in place of the default
 *   allow-all record, so a denied purpose, an objection, a condition or an expiry is not lost on the way. Its scope
 *   and attachments are the create request's own.
 */
export type SourceRestore = z.infer<typeof SourceRestoreSchema>;

/** The permission record a new source starts with: the Owner's standing declaration, or the one being restored. */
function firstSourcePolicy(s: z.infer<typeof SourceCreateRequest>, actor: string, at: string, restored?: SourceRestore["permission"]) {
  return SourcePolicySchema.parse({
    source_id: s.id,
    permission_version: 1,
    permissions:
      restored?.permissions ??
      Object.fromEntries(
        SOURCE_PURPOSES.map((purpose) => [
          purpose,
          !s.site_fulltext && (purpose === "public_original_fulltext" || purpose === "public_translation") ? "deny" : "allow",
        ]),
      ),
    evidence: restored?.evidence ?? [
      {
        kind: "owner_declared",
        url: null,
        checked_at: at,
        valid_until: null,
        basis_zh: "Owner 2026-10-01书面答复",
        capabilities: [...SOURCE_PURPOSES],
        scope: s.permission_scope,
      },
    ],
    scope: s.permission_scope,
    conditions: restored?.conditions ?? [],
    attachments_in_scope: s.attachments_in_scope,
    reviewed_by: actor,
    reviewed_at: at,
    expires_at: restored?.expires_at ?? null,
    licence_label_zh: restored?.licence_label_zh ?? "负责人声明许可；来源异议或指示可逐项收紧",
  });
}

/**
 * Everything createSource would refuse for this request and restore, checked without writing: an import validates its
 * whole file with this before it creates the first source, and its dry run lists exactly what would be created.
 */
export function validateSourceRestore(input: unknown, restore: unknown, actor: string) {
  const source = validateSourceCreate(input);
  const restored = SourceRestoreSchema.parse(restore);
  firstSourcePolicy(source, actor, new Date().toISOString(), restored.permission);
  return { source, restore: restored };
}

/**
 * `profile`: where the source publishes from and in which language (sources.jurisdiction, sources.language).
 * `restore`: see SourceRestore; operations scripts only, written in the creating transaction and named in its audit row.
 */
export async function createSource(
  input: unknown,
  actor: string,
  opts: {
    lane?: "news" | "policy";
    principal?: AdminPrincipal;
    profile?: { jurisdiction?: string | null; language?: string | null };
    restore?: SourceRestore;
  } = {},
) {
  const lane = opts.lane ?? "news";
  if (lane !== "news" && lane !== "policy") throw new Error("业务线必须是 news 或 policy");
  // A signed-in person's request never carries a restore; refusing the combination keeps it out of any HTTP entry.
  if (opts.restore && opts.principal) throw new Error("A restore is an operations import, not an administrator request");
  const s = validateSourceCreate(input);
  const restore = opts.restore ? SourceRestoreSchema.parse(opts.restore) : null;
  return sql.begin(async (tx) => {
    if (opts.principal) await requireOwner(opts.principal, tx);
    await tx`SELECT pg_advisory_xact_lock(23622, hashtext(${s.kind + ":" + (sourceIdentity(s.config) ?? s.id)}))`;
    const dup = await findDuplicateSource(s.kind, s.config, tx);
    if (dup) return { created: false as const, duplicate: dup };
    await tx`SELECT pg_advisory_xact_lock(23621, hashtext(${s.id}))`;
    const [row] = await tx`
      INSERT INTO sources (id,name,kind,config,tier,participation_mode,interval_minutes,first_party,tags,site_fulltext,syndicate_fulltext,enabled,health,next_fetch_at,source_date_config_hash,lane,jurisdiction,language,
        owner_entity_id,interval_pinned)
      VALUES (${s.id},${s.name},${s.kind},${tx.json(s.config as never)},${s.tier},${s.participation_mode},${s.interval_minutes},${s.first_party},${s.tags},
        ${s.site_fulltext},${s.syndicate_fulltext},false,'paused',NULL,${sourceDateConfigHash(s.kind, s.config)},${lane},
        ${opts.profile?.jurisdiction ?? null},${opts.profile?.language ?? null},
        ${restore?.owner_entity_id ?? null},${restore?.interval_pinned ?? false}) ON CONFLICT (id) DO NOTHING RETURNING *`;
    if (!row) throw new Conflict(`信源 ID ${s.id} 已存在`);
    const permission = firstSourcePolicy(s, actor, new Date().toISOString(), restore?.permission);
    await appendSourcePolicy(tx, null, permission);
    // The audit row names what was brought back, so the owner and the pin have a recorded author like any later edit.
    const restored = restore
      ? { owner_entity_id: restore.owner_entity_id ?? null, interval_pinned: restore.interval_pinned ?? false, permission_restored: !!restore.permission }
      : {};
    await audit(actor, "source.create", `source:${s.id}`, null, null, { ...s, lane, ...(opts.profile ?? {}), ...restored }, undefined, tx);
    return { created: true as const, source: row };
  });
}

/** Evidence text recorded when news full text is opened by the Owner decision of 2026-11-07. */
export const NEWS_FULLTEXT_BASIS_ZH =
  "Owner 2026-11-07 决定（DEC-78补充·新闻原文全文与中文译文）：资讯线第三方媒体在本站页面直接放原文全文加中文全文翻译，接受版权和新闻信息服务许可的风险，推翻 2026-10-05 的收紧；站外再分发全文仍关闭。";
const FULLTEXT_PURPOSES = ["public_original_fulltext", "public_translation"] as const;
const RESTRICTING_EVIDENCE = ["source_objection", "owner_instruction", "legal_requirement"];

export type NewsFulltextStatus = "opened" | "would_open" | "already_open" | "kept_tightened" | "needs_review" | "missing_policy";

/**
 * Opens site full text and its Chinese translation for news-lane editorial sources (Owner 2026-11-07, overturning the
 * 2026-10-05 tightening of DEC-40). It does what the admin source page does, one source per transaction: a new
 * permission version with both purposes allowed and an `owner_declared` evidence entry, `site_fulltext = true`, an
 * audit row for each, and a republication of the source's articles. Off-site redistribution (`syndicate_fulltext`) is
 * not touched. Idempotent; a dry run (apply=false) writes nothing.
 *
 * Per-source tightening still wins: a source objection or legal requirement, or an owner instruction that closed full
 * text or translation for this source, keeps the source closed and is listed (includeOwnerClosed reopens only the last
 * kind). Policies with conditions, excluded content or an expiry are listed for review instead of being changed.
 * Closing a source again from the admin page (site_fulltext=false) records an owner instruction, so a later run keeps
 * it closed.
 */
export async function openNewsFulltext(actor: string, opts: { apply?: boolean; includeOwnerClosed?: boolean; reason?: string } = {}) {
  if (!actor.trim()) throw new Error("Actor is required");
  const reason = opts.reason?.trim() || NEWS_FULLTEXT_BASIS_ZH;
  const candidates = await sql<{ id: string; name: string }[]>`
    SELECT id,name FROM sources WHERE lane='news' AND participation_mode='editorial' AND archived_at IS NULL ORDER BY id`;
  const [archived] = await sql<{ n: number }[]>`
    SELECT count(*)::int AS n FROM sources WHERE lane='news' AND participation_mode='editorial' AND archived_at IS NOT NULL`;
  const results: { id: string; name: string; status: NewsFulltextStatus; basis?: string[] }[] = [];
  for (const candidate of candidates) {
    results.push(
      await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(23621, hashtext(${candidate.id}))`;
        const [source] = await tx<{ id: string; name: string; lane: string; participation_mode: string; archived_at: Date | null; site_fulltext: boolean }[]>`
          SELECT id,name,lane,participation_mode,archived_at,site_fulltext FROM sources WHERE id=${candidate.id} FOR UPDATE`;
        const row = { id: candidate.id, name: candidate.name };
        if (source?.lane !== "news" || source.participation_mode !== "editorial" || source.archived_at)
          return { ...row, status: "needs_review" as const, basis: ["source changed while the run was in progress"] };
        const current = await readCurrentSourcePolicy(source.id, tx);
        if (!current) return { ...row, status: "missing_policy" as const };
        const allowed = FULLTEXT_PURPOSES.every((purpose) => current.permissions[purpose] === "allow");
        if (allowed && source.site_fulltext) return { ...row, status: "already_open" as const };
        const restricting = current.evidence.filter(
          (e) =>
            RESTRICTING_EVIDENCE.includes(e.kind) &&
            (e.kind !== "owner_instruction" || e.capabilities.some((c) => (FULLTEXT_PURPOSES as readonly string[]).includes(c))),
        );
        const blocking = restricting.filter((e) => e.kind !== "owner_instruction" || !opts.includeOwnerClosed);
        if (blocking.length) return { ...row, status: "kept_tightened" as const, basis: blocking.map((e) => `${e.kind}: ${e.basis_zh}`) };
        if (current.conditions.length || current.scope.excluded_content.length || current.expires_at !== null)
          return { ...row, status: "needs_review" as const, basis: ["conditions, excluded content or an expiry on the current permission"] };
        if (!opts.apply) return { ...row, status: "would_open" as const };
        const at = new Date().toISOString();
        if (!allowed) {
          const change = await appendSourcePolicy(tx, current.permission_version, {
            ...current,
            permission_version: current.permission_version + 1,
            reviewed_by: actor,
            reviewed_at: at,
            permissions: { ...current.permissions, public_original_fulltext: "allow", public_translation: "allow" },
            evidence: [
              ...current.evidence,
              {
                kind: "owner_declared",
                url: null,
                checked_at: at,
                valid_until: null,
                basis_zh: NEWS_FULLTEXT_BASIS_ZH,
                capabilities: [...FULLTEXT_PURPOSES],
                scope: current.scope,
              },
            ],
          });
          await audit(actor, "source.permission", `source:${source.id}`, reason, change.before, change.after, undefined, tx);
        }
        if (!source.site_fulltext) {
          await tx`UPDATE sources SET site_fulltext=true, updated_at=now() WHERE id=${source.id}`;
          await audit(actor, "source.update", `source:${source.id}`, reason, { site_fulltext: false }, { site_fulltext: true }, undefined, tx);
        }
        await queueSourceRepublication(source.id, actor, tx);
        return { ...row, status: "opened" as const };
      }),
    );
  }
  const counts = Object.fromEntries(
    (["opened", "would_open", "already_open", "kept_tightened", "needs_review", "missing_policy"] as const).map((status) => [
      status,
      results.filter((r) => r.status === status).length,
    ]),
  );
  return { applied: !!opts.apply, counts, archivedSkipped: archived?.n ?? 0, sources: results };
}

export async function fetchNow(id: string, actor: string, principal?: AdminPrincipal) {
  return sql.begin(async (tx) => {
    if (principal) await requireOwner(principal, tx);
    const [scope] = await tx<{ lane: SourceRow["lane"]; archived_at: Date | null }[]>`SELECT lane,archived_at FROM sources WHERE id=${id}`;
    if (!scope) return null;
    if (scope.archived_at) throw new Conflict("信源已归档，不能重新采集。");
    await requireRuntimeRunning(scope.lane, ["collection"], tx);
    await tx`SELECT pg_advisory_xact_lock(23621, hashtext(${id}))`;
    const [s] = await tx<
      { id: string; kind: string; config: Record<string, unknown>; lane: SourceRow["lane"]; archived_at: Date | null }[]
    >`SELECT id, kind, config, lane, archived_at FROM sources WHERE id = ${id} FOR SHARE`;
    if (!s) return null;
    if (s.archived_at) throw new Conflict("信源已归档，不能重新采集。");
    if (s.lane !== scope.lane) throw new Conflict("信源业务线已变化，请刷新后重试。");
    const own = kindHooks(s.kind).find((hook) => hook.fetchNow);
    if (own?.fetchNow) {
      const result: unknown = JSON.parse(JSON.stringify(await own.fetchNow({ id: s.id, config: s.config, lane: s.lane }, tx)));
      if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Invalid module source result");
      await audit(actor, "source.fetch", `source:${id}`, null, null, result, undefined, tx);
      return { jobId: null };
    }
    const jobId =
      s.kind === "mp_account"
        ? await enqueue(QUEUES.mpCheck, { sourceId: id, reason: "manual", lane: s.lane }, { singletonKey: `mp:${id}` }, tx)
        : await enqueueSourceFetch(s.lane, { sourceId: id, force: true }, {}, tx);
    await audit(actor, "source.fetch", `source:${id}`, null, null, { jobId }, undefined, tx);
    return { jobId };
  });
}

/** The sources on one business line (ADR-0016), for checks of one line that must not count the other line's material. */
export async function sourceIdsOnLane(lane: SourceRow["lane"]): Promise<string[]> {
  return (await sql<{ id: string }[]>`SELECT id FROM sources WHERE lane = ${lane}`).map((r) => r.id);
}

/** Each source's participation mode (editorial, hot_signal, isolated), for public reads that check many items at once. */
export async function sourceParticipationModes(ids: readonly string[], db: Db = sql): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await db<{ id: string; participation_mode: string }[]>`SELECT id,participation_mode FROM sources WHERE id=ANY(${[...ids]}::text[])`;
  return new Map(rows.map((r) => [r.id, r.participation_mode]));
}

/** Scheduled processing recovery respects sources explicitly paused or archived by an editor. */
export async function activeNewsSourceIds(db: Db = sql, participation?: "editorial" | "hot_signal"): Promise<string[]> {
  return (
    await db<{ id: string }[]>`SELECT id FROM sources WHERE lane='news' AND enabled AND archived_at IS NULL
    AND (${participation ?? null}::text IS NULL OR participation_mode=${participation ?? null})`
  ).map((r) => r.id);
}

/** A current acquisition snapshot; it does not itself grant permission or hold a network-time lock. */
export async function readSourceDateContext(sourceId: string, db: Db = sql): Promise<SourceRow | null> {
  const [source] = await db<SourceRow[]>`SELECT id, name, kind, config, tier, participation_mode, lane, first_party,
    interval_minutes, enabled, cursor, fail_count, archived_at FROM sources WHERE id = ${sourceId}`;
  return source ?? null;
}

/** Caller holds the permission lock first. Configuration stays stable until the material commit. */
export async function lockSourceDateConfiguration(tx: Tx, sourceId: string, expectedHash: string): Promise<void> {
  const [source] = await tx<{ enabled: boolean; kind: SourceRow["kind"]; config: Record<string, unknown>; source_date_config_hash: string | null }[]>`
    SELECT enabled, kind, config, source_date_config_hash FROM sources WHERE id = ${sourceId} FOR UPDATE`;
  if (!source?.enabled || sourceDateConfigHash(source.kind, source.config) !== expectedHash) throw new Conflict("Stale source date configuration");
  // Existing sources acquire their deterministic identity without inventing a date or a permission.
  if (source.source_date_config_hash === null) await tx`UPDATE sources SET source_date_config_hash = ${expectedHash} WHERE id = ${sourceId}`;
  else if (source.source_date_config_hash !== expectedHash) throw new Conflict("Stale source date configuration");
}

import { appendSourcePolicy, readCurrentSourcePolicy } from "../sources/permission-store.ts";
export { policySourceCoverage } from "../sources/policy-coverage.ts";
import { SOURCE_PURPOSES, SourcePolicySchema } from "@amp/contracts/source-policy";
import { SourceCreateRequest } from "@amp/contracts/http/private";
export {
  readCurrentSourcePolicy,
  readCurrentPublicPolicy,
  readCurrentPublicPolicies,
  publicProcessingAllowed,
  publicProcessingAllowedBy,
  lockCurrentSourcePolicies,
  evaluateSourcePolicy,
  evaluatePublicSourcePolicy,
  type PublicSourcePolicy,
} from "../sources/permission-store.ts";
export { parseSourceDate } from "../sources/date-extraction.ts";

/** Explicit permission edit; no HTTP caller is activated by this storage capability. */
export async function saveSourcePolicy(
  id: string,
  input: {
    policy: Record<string, unknown>;
    expectedVersion: number | null;
    reason: string;
    expectedSourceGuard?: { ownerEntityId: string | null };
  },
  actor: string,
) {
  if (!actor.trim() || !input.reason.trim()) throw new Error("Permission editor and reason are required");
  const guard = Object.hasOwn(input, "expectedSourceGuard")
    ? z.strictObject({ ownerEntityId: z.string().nullable() }).safeParse(input.expectedSourceGuard)
    : null;
  if (guard && !guard.success) throw new Conflict("来源守卫无效，许可未保存。");
  return sql.begin(async (tx) => {
    if (guard?.success) {
      await tx`SELECT pg_advisory_xact_lock(23621, hashtext(${id}))`;
      const [source] = await tx<{ owner_entity_id: string | null; archived_at: Date | null }[]>`
        SELECT owner_entity_id,archived_at FROM sources WHERE id=${id} FOR SHARE`;
      if (!source || source.archived_at !== null || source.owner_entity_id !== guard.data.ownerEntityId)
        throw new Conflict("信源机构归属或归档状态已变化，许可未保存。");
    }
    const change = await appendSourcePolicy(tx, input.expectedVersion, {
      ...input.policy,
      source_id: id,
      permission_version: (input.expectedVersion ?? 0) + 1,
      reviewed_by: actor,
      reviewed_at: new Date().toISOString(),
    });
    await audit(actor, "source.permission", `source:${id}`, input.reason, change.before, change.after, undefined, tx);
    return change.after;
  });
}

import { stableJson } from "../lib/ids.ts";

/** A policy observation is accepted only against the still-current explicit source configuration. */
export async function lockPolicySourceConfiguration(tx: Tx, expected: Pick<SourceRow, "id" | "kind" | "config">) {
  const [row] = await tx`SELECT kind,config,lane,enabled FROM sources WHERE id=${expected.id} FOR SHARE`;
  if (row?.lane !== "policy" || !row.enabled || row.kind !== expected.kind || stableJson(row.config) !== stableJson(expected.config))
    throw new Error("Policy source configuration changed or paused");
}

/** Acquisition reports success through the sources-owned port, within its original control transaction. */
export async function recordSourceCollectionSuccess(sourceId: string, cursor: Record<string, unknown>, db: Db) {
  await lockSourceCollectionActive(db as Tx, sourceId);
  await db`UPDATE sources SET last_fetch_at=now(),last_ok_at=now(),fail_count=0,last_error=NULL,health='ok',cursor=${db.json(cursor as never)},updated_at=now(),
   next_fetch_at=now()+make_interval(mins=>interval_minutes) WHERE id=${sourceId}`;
}

export class SourceCollectionPaused extends Conflict {}
/** The SHARE lock conflicts with pause/archive UPDATE and remains held until the material/cursor commit. */
export async function lockSourceCollectionActive(tx: Tx, sourceId: string) {
  await tx`SELECT pg_advisory_xact_lock_shared(23621, hashtext(${sourceId}))`;
  const [source] = await tx<{ enabled: boolean; archived_at: Date | null }[]>`SELECT enabled,archived_at FROM sources WHERE id=${sourceId} FOR SHARE`;
  if (!source?.enabled || source.archived_at) throw new SourceCollectionPaused("信源已暂停或归档，当前采集结果不再入库。");
}

/** Archive fences all collection writes, including material without a source-date observation. */
export async function lockSourceNotArchived(tx: Tx, sourceId: string) {
  const [source] = await tx<{ archived_at: Date | null }[]>`SELECT archived_at FROM sources WHERE id=${sourceId} FOR SHARE`;
  if (!source || source.archived_at) throw new Conflict("信源已归档，当前采集结果不再入库。");
}

export async function archiveSource(
  id: string,
  input: { version: string; reason: string; high_risk_confirmed: boolean },
  actor: string,
  principal?: AdminPrincipal,
) {
  if (!input.high_risk_confirmed || !input.reason.trim()) throw new Conflict("归档须填写原因并确认已了解后果。");
  return sql.begin(async (tx) => {
    if (principal) await requireOwner(principal, tx);
    const [before] = await tx`SELECT * FROM sources WHERE id=${id} FOR UPDATE`;
    if (!before) return null;
    if (new Date(before.updated_at).toISOString() !== input.version) throw new Conflict("信源已被其他操作修改，请刷新后再改");
    if (before.archived_at) throw new Conflict("信源已经归档，不能撤销。");
    const [source] = await tx`UPDATE sources SET archived_at=now(),enabled=false,next_fetch_at=NULL,updated_at=now() WHERE id=${id} RETURNING *`;
    await tx`UPDATE sources.source_previews SET status='failed',error='信源已归档，预览已失效。',completed_at=now(),execution_token=NULL,lease_until=NULL WHERE source_id=${id} AND status IN ('queued','running')`;
    await audit(actor, "source.archive", `source:${id}`, input.reason, { enabled: before.enabled }, { archived_at: source!.archived_at }, undefined, tx);
    return { source: source! };
  });
}

import { withSourceCrawl, CrawlDeferred } from "../acquisition/crawl.ts";
export async function previewSource(draft: Parameters<typeof previewSourceUnpaced>[0]) {
  const source = { name: draft.id, enabled: true, cursor: null, tier: "T2", participation_mode: "editorial", lane: "news", ...draft } as SourceRow;
  try {
    return await withSourceCrawl(source, `preview:${source.id}`, () => previewSourceUnpaced(draft), { signal: source.collectionSignal });
  } catch (error) {
    if (error instanceof CrawlDeferred) return { ms: 0, count: 0, items: [], status: "deferred", retryAt: error.retryAt.toISOString(), reason: error.reason };
    throw error;
  }
}

/** Scheduler wait does not count as a fetch success/failure or change source enablement. */
export async function deferSourceFetch(sourceId: string, retryAt: Date) {
  await sql`UPDATE sources SET next_fetch_at=${retryAt} WHERE id=${sourceId} AND enabled`;
}

export { sourceTargets } from "../sources/target-catalogue.ts";

export { sourceCoverage } from "../sources/coverage-matrix.ts";
export { exportSourceTargets } from "./source-exports.ts";
/** Explicit source choices for model routing; contains no connection or permission secrets. */
export async function modelFallbackSources(db: Db = sql) {
  return db<{ id: string; name: string; lane: "news" | "policy" }[]>`SELECT id,name,lane FROM sources ORDER BY lane,name,id`;
}

export async function sourceDateConfiguration(sourceId: string, db: Db = sql) {
  const [row] = await db<{ lane: "news" | "policy"; kind: SourceRow["kind"]; config: SourceRow["config"]; source_date_config_hash: string | null }[]>`
    SELECT lane,kind,config,source_date_config_hash FROM sources WHERE id=${sourceId}`;
  return row
    ? {
        lane: row.lane,
        storedConfigHash: row.source_date_config_hash,
        configHash: row.source_date_config_hash === sourceDateConfigHash(row.kind, row.config) ? row.source_date_config_hash : null,
      }
    : null;
}

/** Private audit scope reads identities/names only and never source configuration or permissions. */
export async function newsAuditSourceNames(db: Db) {
  return db<{ id: string; name: string }[]>`SELECT id,name FROM sources WHERE lane='news'`;
}

export { SourcePolicyConflict } from "../sources/permission-store.ts";
export type { SourceRow } from "../sources/types.ts";
