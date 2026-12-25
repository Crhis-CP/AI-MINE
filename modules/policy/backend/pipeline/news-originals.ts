/**
 * 新闻反查官方原文 (TASK-0923): news reports often link the official original of a legal instrument (a gazette
 * resolution, a ministry decree). Each link a policy source's own single-object pattern accepts becomes a material of
 * that source (via "news_link"), so the policy pipeline archives, gates and triages the original exactly like one its
 * directory listed. The report itself never enters the policy column. No model, no fetch here: only stored links.
 */
import { evaluateSourcePolicy, readCurrentSourcePolicy } from "@amp/backend/sources/permission-store";
import { readSourceDateContext, sourceIdsOnLane } from "@amp/backend/sources/store";
import { upsertMaterial } from "@amp/backend/content/materials";
import { readNewsLinksAfter } from "@amp/backend/publication/items";
import { runtimeControlSnapshot } from "@amp/backend/operations/lane-controls";
import { policyProfile } from "../core/automation-profile.ts";

export type NewsOriginalsCursor = { updatedAt: string; articleId: string };
export const NEWS_ORIGINALS_START: NewsOriginalsCursor = { updatedAt: "1970-01-01T00:00:00.000Z", articleId: "" };
/** Reports read per sweep, and links taken from one report (a link list or a tag page must not flood a source). */
export const NEWS_ORIGINALS_REPORTS = 500;
export const NEWS_ORIGINALS_LINKS_PER_REPORT = 20;
/** Failed links waiting for another try (TASK-1047). At this many the cursor stops, so nothing is passed unrecorded. */
export const NEWS_ORIGINALS_RETRIES = 50;
/** Tries before a link is given up: 5 minutes after the first failure, doubling to once a day, nearly four days in all. */
const ATTEMPTS = 12;
const retryMinutes = (attempts: number) => Math.min(5 * 2 ** (attempts - 1), 1440);

/** One link that failed, kept in the sweep's own run record together with the cursor. */
export type NewsOriginalsRetry = { sourceId: string; url: string; attempts: number; nextAt: string };

export type NewsOriginalsResult = {
  cursor: NewsOriginalsCursor;
  reports: number;
  matched: number;
  created: number;
  bySource: Record<string, number>;
  /** Links that failed in this pass; each is in `retry`, or in `abandoned` when its tries ran out. */
  failed: number;
  abandoned: number;
  retry: NewsOriginalsRetry[];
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
 * failure on one URL does not hold up the others: the cursor moves on and the link goes to the retry list, which the
 * caller stores beside the cursor and hands back. Only a full list stops the cursor.
 */
export async function collectNewsOriginals(
  after: NewsOriginalsCursor,
  { limit = NEWS_ORIGINALS_REPORTS, retry = [], now = new Date() }: { limit?: number; retry?: readonly NewsOriginalsRetry[]; now?: Date } = {},
): Promise<NewsOriginalsResult> {
  const result: NewsOriginalsResult = {
    cursor: after,
    reports: 0,
    matched: 0,
    created: 0,
    bySource: {},
    failed: 0,
    abandoned: 0,
    retry: [...retry],
    materials: [],
  };
  const reports = await readNewsLinksAfter(after, limit),
    due = retry.filter((row) => row.nextAt <= now.toISOString());
  if (!reports.length && !due.length) return result;
  const sources = await candidateSources();
  // No source to judge the links by (all disabled, or none configured): leave them for when there is one.
  if (!sources.length) return result;
  const control = await runtimeControlSnapshot("policy", ["collection"]);
  if (control.paused) return result;

  /** Records the link as the source's material; false when it failed and should be tried again. */
  const record = async (sourceId: string, url: string) => {
    try {
      if (!(await admitted(sourceId, url))) return true;
      // The title is the URL until the pipeline archives the original and reads its own title.
      const stored = await upsertMaterial({ sourceId, url, title: url, via: "news_link" }, undefined, control);
      if (stored.created) {
        result.created++;
        result.materials.push({ sourceId, materialId: stored.articleId });
        result.bySource[sourceId] = (result.bySource[sourceId] ?? 0) + 1;
      }
      return true;
    } catch {
      result.failed++;
      return false;
    }
  };
  const again = (sourceId: string, url: string, attempts: number): NewsOriginalsRetry => ({
    sourceId,
    url,
    attempts,
    nextAt: new Date(now.getTime() + retryMinutes(attempts) * 60_000).toISOString(),
  });

  for (const row of due) {
    // A source disabled or changed meanwhile uses up a try as well, so its links cannot fill the list for good.
    const taken = sources.some((source) => source.sourceId === row.sourceId && source.pattern.test(row.url));
    const at = result.retry.indexOf(row);
    if (taken && (await record(row.sourceId, row.url))) result.retry.splice(at, 1);
    else if (row.attempts + 1 < ATTEMPTS) result.retry[at] = again(row.sourceId, row.url, row.attempts + 1);
    else {
      result.retry.splice(at, 1);
      result.abandoned++;
      console.error(JSON.stringify({ level: "error", msg: "news-linked original given up", sourceId: row.sourceId, url: row.url, attempts: row.attempts + 1 }));
    }
  }
  for (const report of reports) {
    if (result.retry.length >= NEWS_ORIGINALS_RETRIES) break;
    for (const url of report.urls.slice(0, NEWS_ORIGINALS_LINKS_PER_REPORT)) {
      for (const source of sources) {
        if (!source.pattern.test(url)) continue;
        result.matched++;
        if ((await record(source.sourceId, url)) || result.retry.some((row) => row.sourceId === source.sourceId && row.url === url)) continue;
        result.retry.push(again(source.sourceId, url, 1));
      }
    }
    result.reports++;
    result.cursor = { updatedAt: report.updated_at, articleId: report.article_id };
  }
  return result;
}
