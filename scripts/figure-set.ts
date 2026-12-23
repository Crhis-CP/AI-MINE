// The numbers-and-dates set (TASK-1091): draws, read-only, the Chinese copy of featured articles beside the pieces of
// their originals that state a number or a date, for two judges to hold the one against the other
// (docs/05-quality/selection-handbook.md section 8). It also records what the program's own figure check
// (packages/backend/src/pipeline/understand) makes of the same copies, in files the judges open only afterwards, so
// their answers show both how often a featured copy carries a wrong figure and how often the program's findings are right.
//   docker compose exec -T worker node scripts/figure-set.ts [--since YYYY-MM-DD --until YYYY-MM-DD] [--n 80] [--out <dir>]
// Without dates it takes the last whole Beijing week; dates are Beijing days and --until is exclusive. A window holds
// the copies whose pick was first released in it and that readers can see among the picks now.
// It writes no row and calls no model. The copies are read on one read-only snapshot; each is then checked as it is
// stored at that moment, by the worker's own check (observeAnalysis, nothing stored) on the copy readers are shown now,
// which is the judgement's own unless a person revised it since.
// Left out, and counted: posts shown as written; copies whose source does not now allow its text to be sent to an
// outside model and kept (both judges are outside models, and the set keeps the passages in a second place); copies
// whose judgement is gone, incomplete, or older than the stored original.
// A set holds titles and pieces of the sources' text: internal material for the private evaluation repository, never a
// public page. Runbook: docs/runbooks/exam.md.
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { evaluateSourcePolicy, readCurrentSourcePolicy } from "@amp/backend/admin/sources";
import { closeDb, initializeDb, type Sql, sql, type Tx } from "@amp/backend/db";
import { ARTICLE_CHECK_RECIPE, figureSource } from "../packages/backend/src/pipeline/understand/checks.ts";
import { observeAnalysis } from "../packages/backend/src/pipeline/understand/observe.ts";
import { selectedCondition } from "../packages/backend/src/publication/items.ts";
import { normalizeSourceLanguage } from "../packages/backend/src/sources/config-keys.ts";
import { publishWeek, weekStart } from "./accuracy-sample.ts";
import { batchName, type DrawnCopy, drawOrder, passagesOf, type SetSummary, setFiles, summaryLines, wordsRead } from "./figure-set-core.ts";
import { readSnapshot } from "./read-snapshot.ts";

/** Copies per set when nothing else is asked: about a week of picks, and what one judge reads in a sitting. */
export const DEFAULT_COPIES = 80;

interface Featured {
  articleId: string;
  sourceId: string;
  source: string;
  url: string;
  language: string | null;
  post: boolean;
  /** The article's latest judgement, if it has any. */
  analysisId: number | null;
  title: string;
  summary: string | null;
  reason: string | null;
}

/** The picks first released in [since, until) that readers can see among the picks at `at`, on one snapshot. */
async function readFeatured(db: Sql, since: Date, until: Date, at: Date): Promise<Featured[]> {
  return readSnapshot(db, async (tx: Tx) => {
    const rows = await tx<
      {
        article_id: string;
        source_id: string;
        source: string;
        url: string;
        language: string | null;
        post: boolean;
        analysis_id: string | null;
        title: string;
        summary: string | null;
        reason: string | null;
      }[]
    >`
      SELECT p.article_id, p.source_id, s.name AS source, p.url, a.language, p.is_original_post AS post, p.title, p.summary, p.reason,
        (SELECT j.id FROM analyses j WHERE j.article_id = p.article_id ORDER BY j.input_revision DESC, j.id DESC LIMIT 1)::text AS analysis_id
      FROM publications p JOIN sources s ON s.id = p.source_id JOIN articles a ON a.id = p.article_id
      WHERE ${selectedCondition(at)} AND p.first_selected_at >= ${since} AND p.first_selected_at < ${until}
      ORDER BY p.article_id`;
    return rows.map((row) => ({
      articleId: row.article_id,
      sourceId: row.source_id,
      source: row.source,
      url: row.url,
      language: normalizeSourceLanguage(row.language),
      post: row.post,
      analysisId: row.analysis_id === null ? null : Number(row.analysis_id),
      title: row.title,
      summary: row.summary,
      reason: row.reason,
    }));
  });
}

/** What the pipeline asks of a source before a body leaves for an outside model (news-fallback.ts lockNewsProcessingPermissions, "body"). */
const NEEDED = ["external_model", "process_locally", "store_fulltext"] as const;

/**
 * Whether passages of this original may go in a set now. The judges are two outside models and the set keeps the
 * passages in a second place, so the source is asked what the pipeline asks before it sends a body out; any answer
 * but allow, to any of the three, leaves the copy out.
 */
async function mayBeShown(sourceId: string, url: string): Promise<boolean> {
  const policy = await readCurrentSourcePolicy(sourceId);
  if (!policy) return false;
  for (const capability of NEEDED) {
    const permit = await evaluateSourcePolicy({
      source_id: sourceId,
      lane: "news",
      capability,
      expected_permission_version: policy.permission_version,
      resource: { url, attachment: false, document_type: null },
    });
    if (permit.decision !== "allow") return false;
  }
  return true;
}

export interface FigureSet {
  summary: SetSummary;
  files: Record<string, string>;
}

/**
 * One set: every usable featured copy of the window, or `copies` of them where there are more, taken in an order
 * nobody chooses (drawOrder). Reads only.
 */
export async function drawFigureSet(db: Sql, window: { since: Date; until: Date; at: Date }, copies: number): Promise<FigureSet> {
  const batch = batchName(window.since, window.until);
  const featured = await readFeatured(db, window.since, window.until, window.at);
  const leftOut: Record<string, number> = { post: 0, no_permit: 0, missing: 0, not_judged: 0, superseded: 0, stale: 0 };
  const usable = new Map<string, DrawnCopy>();
  for (const item of featured) {
    if (item.post) {
      leftOut.post!++;
      continue;
    }
    if (item.analysisId === null) {
      leftOut.missing!++;
      continue;
    }
    if (!(await mayBeShown(item.sourceId, item.url))) {
      leftOut.no_permit!++;
      continue;
    }
    const outcome = await observeAnalysis(
      { articleId: item.articleId, analysisId: item.analysisId, language: item.language },
      { write: false, copy: { titleZh: item.title, summaryZh: item.summary, reasonZh: item.reason } },
    );
    if (outcome.state === "skipped") {
      leftOut[outcome.reason]!++;
      continue;
    }
    const source = figureSource(outcome.article, item.language);
    const shown = [item.title, item.summary ?? "", item.reason ?? "", outcome.occurredAt ?? ""].join("\n");
    usable.set(item.articleId, {
      article_id: item.articleId,
      source: item.source,
      url: item.url,
      language: item.language,
      source_date: source.sourceDate,
      copy: { title: item.title, summary: item.summary, reason: item.reason, fact_date: outcome.occurredAt },
      ...passagesOf(source.texts, item.language, shown),
      partial: !source.complete,
      image: source.hasImage,
      words_unread: !wordsRead(item.language),
      verdict: outcome.check.verdict,
      findings: outcome.check.figures,
    });
  }
  const drawn = drawOrder(batch, [...usable.keys()])
    .slice(0, copies)
    .map((id) => usable.get(id)!);
  const summary: SetSummary = {
    batch,
    since: window.since.toISOString(),
    until: window.until.toISOString(),
    snapshot_at: window.at.toISOString(),
    featured: featured.length,
    left_out: leftOut,
    usable: usable.size,
    drawn: drawn.length,
    recipe: ARTICLE_CHECK_RECIPE,
  };
  return { summary, files: setFiles(summary, drawn) };
}

/** A Beijing day as written (2026-12-16), as the moment it starts; null for anything else, 2026-02-30 included. */
export function beijingDay(text: string | undefined): Date | null {
  if (!text || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null;
  const start = new Date(`${text}T00:00:00+08:00`);
  return !Number.isNaN(start.getTime()) && new Date(start.getTime() + 8 * 3_600_000).toISOString().startsWith(text) ? start : null;
}

async function main() {
  const { values } = parseArgs({
    options: { since: { type: "string" }, until: { type: "string" }, n: { type: "string", default: String(DEFAULT_COPIES) }, out: { type: "string" } },
  });
  const at = new Date();
  const n = Number(values.n);
  const dated = values.since !== undefined || values.until !== undefined;
  const until = dated ? beijingDay(values.until) : weekStart(at);
  const since = dated ? beijingDay(values.since) : new Date(weekStart(at).getTime() - 7 * 86_400_000);
  if (!Number.isInteger(n) || n < 1 || n > 300 || !since || !until || since >= until || until > at) {
    console.error(
      "usage: figure-set.ts [--since YYYY-MM-DD --until YYYY-MM-DD] [--n 1..300] [--out <dir>]; Beijing days, --until exclusive and not in the future; nothing read",
    );
    process.exit(2);
  }
  const root = path.resolve(values.out ?? path.join(tmpdir(), "aimine-eval"));
  const dir = path.join(root, "exams", "figures", batchName(since, until));
  // The judges' answers point at the copies' numbers: a window is drawn once.
  if (existsSync(dir)) {
    console.error(`figure set: ${dir} exists; a window is drawn once (move it away to draw again); nothing read`);
    process.exit(2);
  }
  await initializeDb("worker");
  try {
    const set = await drawFigureSet(sql, { since, until, at }, n);
    if (!set.summary.drawn) {
      console.log([...summaryLines(set.summary), "没有可出题的稿，什么都没写。"].join("\n"));
      return;
    }
    publishWeek(dir, set.files);
    console.log([...summaryLines(set.summary), `题目：${dir}（内部材料，只放私有评测仓库）`].join("\n"));
  } finally {
    await closeDb();
  }
}

if (import.meta.main) await main();
