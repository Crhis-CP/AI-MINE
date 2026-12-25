import { readReportIdentityDecision } from "../events/report-pairs.ts";
import {
  ReportMaterialBinding,
  ReportGroupProjectionChange,
  type ReportGroupCandidateReader,
  type ReportGroupMember,
  type ReportGroupMembersReader,
  type ReportGroupProjector,
} from "@amp/contracts/site";
import { publicMaterialVersions } from "../content/grouping.ts";
import { evaluatePublicSourcePolicy, publicProcessingAllowedBy, type PublicSourcePolicy } from "../sources/permission-store.ts";
import { sourceParticipationModes } from "../sources/store.ts";
import { sql, type Db } from "../db.ts";
import { stableJson } from "../lib/ids.ts";
import { confirmedSelected, fetchItemsByIds, originalPostAdmissionCondition } from "./items.ts";
import { attachSourcePolicies } from "./reader-context.ts";
import { readReportMembershipHolds, readReportCandidateRows } from "./groups.ts";
import { promptVersion } from "../editorial/prompts.ts";

/**
 * projectReportGroup wrote the pair but readers' current view does not hold it (for example a source permission
 * projection that denies public processing). Deterministic for unchanged inputs: callers record it, never retry it.
 */
export class ReportGroupNotPublic extends Error {
  constructor() {
    super("Report-group projection lost its current public binding");
  }
}

interface StoredMember {
  article_id: string;
  group_id: string;
  anchor_article_id: string;
  article_binding: ReportMaterialBinding;
  anchor_binding: ReportMaterialBinding;
  article_publication_revision: number;
  anchor_publication_revision: number;
  recipe: string;
  input_fingerprint: string;
}

/** The columns a membership check reads: the same rows and gates as fetchItemsByIds, without bodies or story fields. */
interface MembershipRow {
  id: string;
  revision: number;
  visibility: string;
  eligible: boolean;
  selected: boolean;
  visible_after: Date | null;
  url: string;
  source_id: string;
  source_mode: string | undefined;
  source_policy?: unknown;
}

/**
 * A list page checks every stored member in its scope (tens of thousands on 全部动态), so this reads only what the check
 * uses instead of hydrating whole items (about ten times faster), and binds the ids as one array, not one parameter each.
 * The source's participation mode and public permission come from their owners' reads, once per source.
 */
async function membershipRows(ids: string[], db: Db): Promise<Map<string, MembershipRow>> {
  if (!ids.length) return new Map();
  const rows = await db<Omit<MembershipRow, "source_mode">[]>`
    SELECT p.article_id AS id,p.revision,p.visibility,p.eligible,(${confirmedSelected()}) AS selected,p.visible_after,p.url,p.source_id
    FROM publications p WHERE p.article_id=ANY(${ids}::text[]) AND ${originalPostAdmissionCondition()}`;
  const modes = await sourceParticipationModes([...new Set(rows.map((row) => row.source_id))], db);
  const withModes: MembershipRow[] = rows.map((row) => ({ ...row, source_mode: modes.get(row.source_id) }));
  await attachSourcePolicies(withModes, db);
  return new Map(withModes.map((row) => [row.id, row]));
}

/**
 * The stored rows of these articles and of their anchors. Two plain key lookups rather than one `… OR article_id IN
 * (subquery)`: once a connection has run that combined statement a few times with a handful of ids, PostgreSQL keeps a
 * generic plan for it, which took over a second on a list page's ten thousand ids (measured 138 ms → 1.5 s).
 */
async function storedMembers(ids: string[], db: Db): Promise<StoredMember[]> {
  if (!ids.length) return [];
  const own = await db<StoredMember[]>`SELECT * FROM publication.report_group_members WHERE article_id=ANY(${ids}::text[])`;
  const seen = new Set(own.map((r) => r.article_id));
  const anchors = [...new Set(own.map((r) => r.anchor_article_id))].filter((id) => !seen.has(id));
  return anchors.length
    ? [...own, ...(await db<StoredMember[]>`SELECT * FROM publication.report_group_members WHERE article_id=ANY(${anchors}::text[])`)]
    : own;
}

/** Public reads check only publication-owned membership and current safe material/permission views. */
export async function currentReportMemberships(ids: string[], db: Db = sql, now = new Date()) {
  return (await timedReportMemberships(ids, db, now)).members;
}

/** Every instant after `now` at which this permission projection can change its answer by the clock alone. */
function permissionChangeTimes(policy: PublicSourcePolicy | null): string[] {
  if (!policy) return [];
  return [
    policy.expires_at,
    ...Object.values(policy.grants).flatMap((grants) => grants.map((grant) => grant.expires_at)),
    ...(policy.processing?.grants.map((grant) => grant.expires_at) ?? []),
  ].filter((at): at is string => at !== null);
}

/**
 * currentReportMemberships, together with the first instant after `now` at which the same rows could give another
 * answer by the clock alone (a held member's release, or a source permission or grant expiring); Infinity when none.
 * A caller that keeps the answer must not use it from that instant on.
 */
export async function timedReportMemberships(ids: string[], db: Db = sql, now = new Date()) {
  const stored = await storedMembers(ids, db);
  if (!stored.length) return { members: new Map<string, ReportGroupMember>(), validUntil: Number.POSITIVE_INFINITY };
  const all = [...new Set(stored.flatMap((r) => [r.article_id, r.anchor_article_id]))];
  const [rows, versions, manual] = await Promise.all([membershipRows(all, db), publicMaterialVersions(all, db), readReportMembershipHolds(all, db)]);
  const materialById = new Map(versions.map((m) => [m.id, m]));
  const rootById = new Map(stored.map((m) => [m.article_id, m]));
  const recipe = promptVersion("report-group-identity");
  const held = new Set(manual.map((m) => m.article_id));
  const valid = new Map<string, boolean>();
  let validUntil = Number.POSITIVE_INFINITY;
  const changesAt = (at: number) => {
    if (at > now.getTime() && at < validUntil) validUntil = at;
  };
  for (const id of all) {
    const row = rows.get(id);
    if (row?.selected && row.visible_after) changesAt(row.visible_after.getTime());
    for (const at of permissionChangeTimes(row?.source_policy as PublicSourcePolicy | null)) changesAt(Date.parse(at));
    if (
      row?.visibility !== "public" ||
      !row.eligible ||
      row.source_mode !== "editorial" ||
      (row.selected && (!row.visible_after || row.visible_after > now)) ||
      held.has(id)
    ) {
      valid.set(id, false);
      continue;
    }
    // membershipRows attached each source's public permission in this same read; checking against it costs no query per member.
    const policy = row.source_policy as PublicSourcePolicy | null;
    const resource = { url: row.url, attachment: false, document_type: null };
    valid.set(
      id,
      !!policy?.permission_version &&
        publicProcessingAllowedBy(policy, resource, now.getTime()) &&
        evaluatePublicSourcePolicy(
          policy,
          { source_id: row.source_id, lane: "news", capability: "public_summary", expected_permission_version: policy.permission_version, resource },
          now.getTime(),
        ).decision === "allow",
    );
  }
  const matches = (binding: ReportMaterialBinding, publicationRevision: number) => {
    const row = rows.get(binding.articleId),
      material = materialById.get(binding.articleId);
    return (
      valid.get(binding.articleId) &&
      row?.revision === publicationRevision &&
      row.source_id === binding.sourceId &&
      material?.revision === binding.materialRevision &&
      Number(material.source_date_version) === binding.sourceDateVersion &&
      (row.source_policy as { permission_version?: number } | null)?.permission_version === binding.permissionVersion
    );
  };
  const members = new Map(
    stored.flatMap((r) => {
      const article = ReportMaterialBinding.parse(r.article_binding),
        anchor = ReportMaterialBinding.parse(r.anchor_binding);
      const root = rootById.get(r.anchor_article_id);
      return root?.group_id === r.group_id &&
        root.anchor_article_id === root.article_id &&
        root.recipe === r.recipe &&
        r.recipe === recipe &&
        article.articleId === r.article_id &&
        anchor.articleId === r.anchor_article_id &&
        matches(article, r.article_publication_revision) &&
        matches(anchor, r.anchor_publication_revision)
        ? [[r.article_id, { groupId: r.group_id, article, anchor, recipe: r.recipe }] as const]
        : [];
    }),
  );
  return { members, validUntil };
}

export const readReportGroupMembers: ReportGroupMembersReader<Db> = async (groupId, db) => {
  const ids = (await db<{ article_id: string }[]>`SELECT article_id FROM publication.report_group_members WHERE group_id=${groupId}`).map((r) => r.article_id);
  return [...(await currentReportMemberships(ids, db)).values()];
};

export const readReportGroupCandidates: ReportGroupCandidateReader<Db> = async (input, db) => {
  const rows = await readReportCandidateRows(input, db);
  const memberships = await currentReportMemberships(
    rows.map((r) => r.article_id),
    db,
  );
  return rows.map((r) => ({
    articleId: r.article_id,
    sourceId: r.source_id,
    materialRevision: r.revision,
    title: r.title,
    summary: r.summary,
    timelineAt: r.timeline_at,
    groupId: memberships.get(r.article_id)?.groupId ?? null,
    anchorArticleId: memberships.get(r.article_id)?.anchor.articleId ?? null,
  }));
};

export const projectReportGroup: ReportGroupProjector<Db> = async (input, db) => {
  const value = ReportGroupProjectionChange.parse(input);
  await db`SELECT pg_advisory_xact_lock(hashtext('withdrawal-membership'))`;
  if (!value.projection) {
    const removed = await db`DELETE FROM publication.report_group_members WHERE article_id=${value.articleId} OR anchor_article_id=${value.articleId}`;
    if (removed.count) await db`UPDATE publication.read_watermarks SET version=version+1,withdrawal_version=withdrawal_version+1 WHERE lane='news'`;
    return removed.count > 0;
  }
  const p = value.projection;
  const proof = await readReportIdentityDecision(
    { lane: p.lane, article: p.article, anchor: p.anchor, recipe: p.recipe, inputFingerprint: p.inputFingerprint },
    db,
  );
  if (proof?.relation !== "same_report") return false;
  const ids = [p.article.articleId, p.anchor.articleId];
  const rows = await fetchItemsByIds(ids, db);
  if (rows.size !== 2) return false;
  const currentAnchor = (await db<StoredMember[]>`SELECT * FROM publication.report_group_members WHERE group_id=${p.groupId} LIMIT 1`)[0];
  if (currentAnchor && (currentAnchor.anchor_article_id !== p.anchor.articleId || stableJson(currentAnchor.anchor_binding) !== stableJson(p.anchor)))
    return false;
  const existing = (await currentReportMemberships([p.anchor.articleId], db)).get(p.anchor.articleId);
  if (existing && (existing.groupId !== p.groupId || existing.anchor.articleId !== p.anchor.articleId)) return false;
  let changed = false;
  for (const article of [p.anchor, p.article]) {
    const result =
      await db`INSERT INTO publication.report_group_members(lane,article_id,group_id,anchor_article_id,article_binding,anchor_binding,article_publication_revision,anchor_publication_revision,recipe,input_fingerprint)
      VALUES('news',${article.articleId},${p.groupId},${p.anchor.articleId},${db.json(article)},${db.json(p.anchor)},${rows.get(article.articleId)!.revision},${rows.get(p.anchor.articleId)!.revision},${p.recipe},${p.inputFingerprint})
      ON CONFLICT(article_id) DO UPDATE SET group_id=EXCLUDED.group_id,anchor_article_id=EXCLUDED.anchor_article_id,article_binding=EXCLUDED.article_binding,anchor_binding=EXCLUDED.anchor_binding,
        article_publication_revision=EXCLUDED.article_publication_revision,anchor_publication_revision=EXCLUDED.anchor_publication_revision,recipe=EXCLUDED.recipe,input_fingerprint=EXCLUDED.input_fingerprint,updated_at=pg_catalog.clock_timestamp()
      WHERE (report_group_members.group_id,report_group_members.article_binding,report_group_members.anchor_binding,report_group_members.article_publication_revision,report_group_members.anchor_publication_revision,report_group_members.recipe)
        IS DISTINCT FROM (EXCLUDED.group_id,EXCLUDED.article_binding,EXCLUDED.anchor_binding,EXCLUDED.article_publication_revision,EXCLUDED.anchor_publication_revision,EXCLUDED.recipe)`;
    changed ||= result.count > 0;
  }
  // The event-stage proof passed but readers' own view (public state, permission projection) cannot show the pair; the
  // caller's transaction rolls back the rows above and records the outcome instead of retrying it (TASK-0578).
  if (!(await currentReportMemberships(ids, db)).has(p.article.articleId)) throw new ReportGroupNotPublic();
  if (changed) await db`UPDATE publication.read_watermarks SET version=version+1 WHERE lane='news'`;
  return changed;
};
