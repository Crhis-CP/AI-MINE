/**
 * 新闻反查官方原文 (TASK-0923): public news reports often link the official original of a legal instrument (a gazette
 * resolution, a ministry decree). Each link a policy source's own single-object pattern accepts becomes a material of
 * that source (via "news_link"), so the policy pipeline archives, gates and triages the original exactly like one its
 * directory listed. The report itself never enters the policy column. No model, no fetch here: only stored links.
 */
import { evaluateSourcePolicy, readCurrentSourcePolicy, readSourceDateContext, sourceIdsOnLane } from "@amp/backend/admin/sources";
import { upsertMaterial } from "@amp/backend/content/materials";
import { readPublicNewsLinksAfter } from "@amp/backend/publication/news-links";
import { runtimeControlSnapshot } from "@amp/backend/operations/lane-controls";
import { policyProfile } from "../core/automation-profile.ts";

export type NewsOriginalsCursor = { updatedAt: string; articleId: string };
export const NEWS_ORIGINALS_START: NewsOriginalsCursor = { updatedAt: "1970-01-01T00:00:00.000Z", articleId: "" };
/** Reports read per sweep, and links taken from one report (a link list or a tag page must not flood a source). */
export const NEWS_ORIGINALS_REPORTS = 500;
export const NEWS_ORIGINALS_LINKS_PER_REPORT = 20;

export type NewsOriginalsResult = {
  cursor: NewsOriginalsCursor;
  reports: number;
  matched: number;
  created: number;
  bySource: Record<string, number>;
  failed: number;
  /** New materials, for the caller to queue at once rather than wait for the round-robin discovery to reach them. */
  materials: { sourceId: string; materialId: string }[];
};

type Candidate = { sourceId: string; pattern: RegExp };

/** The enabled policy sources with an automation profile, each with its official single-object pattern. */
async function candidateSources(): Promise<Candidate[]> {
  const out: Candidate[] = [];
  for (const id of await sourceIdsOnLane("policy")) {
    const source = await readSourceDateContext(id);
    if (!source?.enabled || source.lane !== "policy") continue;
    const configured = policyProfile(source);
    if (!configured) continue;
    out.push({ sourceId: id, pattern: new RegExp(configured.profile.officialRole.singleObjectPattern, "u") });
  }
  return out;
}

/** Whether the source's current permission lets this URL be recorded and fetched as one of its materials. */
async function admitted(sourceId: string, url: string) {
  const policy = await readCurrentSourcePolicy(sourceId);
  if (!policy) return false;
  for (const capability of ["fetch", "store_metadata"] as const) {
    const decision = await evaluateSourcePolicy({
      source_id: sourceId,
      lane: "policy",
      capability,
      expected_permission_version: policy.permission_version,
      resource: { url, attachment: false, document_type: null },
    });
    if (decision.decision !== "allow") return false;
  }
  return true;
}

/**
 * One bounded pass from the cursor. Idempotent: a URL already stored for the source only gains a discovery row. A
 * failure on one URL is counted and skipped; the cursor still moves, the link stays in the report for a later repair.
 */
export async function collectNewsOriginals(after: NewsOriginalsCursor, limit = NEWS_ORIGINALS_REPORTS): Promise<NewsOriginalsResult> {
  const reports = await readPublicNewsLinksAfter(after, limit);
  const last = reports.at(-1);
  const result: NewsOriginalsResult = {
    cursor: last ? { updatedAt: last.updated_at, articleId: last.article_id } : after,
    reports: reports.length,
    matched: 0,
    created: 0,
    bySource: {},
    failed: 0,
    materials: [],
  };
  if (!reports.length) return result;
  const sources = await candidateSources();
  if (!sources.length) return result;
  const control = await runtimeControlSnapshot("policy", ["collection"]);
  if (control.paused) return { ...result, cursor: after, reports: 0 };
  for (const report of reports) {
    for (const url of report.urls.slice(0, NEWS_ORIGINALS_LINKS_PER_REPORT)) {
      for (const source of sources) {
        if (!source.pattern.test(url)) continue;
        result.matched++;
        try {
          if (!(await admitted(source.sourceId, url))) continue;
          // The title is the URL until the pipeline archives the original and reads its own title.
          const stored = await upsertMaterial({ sourceId: source.sourceId, url, title: url, via: "news_link" }, undefined, control);
          if (stored.created) {
            result.created++;
            result.materials.push({ sourceId: source.sourceId, materialId: stored.articleId });
            result.bySource[source.sourceId] = (result.bySource[source.sourceId] ?? 0) + 1;
          }
        } catch {
          result.failed++;
        }
      }
    }
  }
  return result;
}
