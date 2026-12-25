import { arrangeDaily } from "./arrangement.ts";
import { dailyEdition, periodEntries } from "./edition.ts";
import { dailyDraft, periodContent } from "./draft.ts";
// Daily, weekly and monthly reports. Windows are Beijing calendar based and written into the report;
// missed schedule points are caught up; regeneration creates a revision. The editors' prompts are in
// the industry pack (industry/prompts/report-*.md), the sections follow its categories.
import { modelFor } from "../providers/capabilities.ts";
import { addDays, isoWeekLabel, isoWeekRange } from "@amp/contracts/time";
import { sql } from "../db.ts";
import { completeReceipt } from "../providers/receipts.ts";
import { shutdownSignal } from "../jobs/queue.ts";
import { assertRuntimeControl, requireRuntimeRunning, runtimeControlSnapshot, type RuntimeControlSnapshot } from "../operations/lane-controls.ts";

import { writePeriod } from "./period-writing.ts";
import { firstScheduledDaily, preserveReportCalendar, requestReportDependents } from "./revision-state.ts";
import { dependentPeriods, periodDates, periodWindow, editionTime, dueDaily, dueWeekly, dueMonthly } from "./periods.ts";
import { storedReportEntries, type StoredReportContent } from "./references.ts";
import { sha256, stableJson } from "../lib/ids.ts";

export interface ReportEntry {
  itemId: string;
  publicationRevision?: number;
  factId: string | null;
  storyPublicId: string | null;
  title: string;
  summary: string;
  sourceName: string;
  sourceUrl: string;
  sourceId: string;
  firstParty: boolean;
  role: string;
  score: number | null;
  publishedAt: string;
}

export interface Candidate extends ReportEntry {
  category: string | null;
  factKey: string;
  related?: ReportEntry[];
}

async function saveReport(
  kind: "daily" | "weekly" | "monthly",
  key: string,
  start: Date,
  end: Date,
  content: Record<string, unknown>,
  model: string | null,
  control: { publication: RuntimeControlSnapshot; processing?: RuntimeControlSnapshot },
) {
  await sql.begin(async (tx) => {
    await assertRuntimeControl(tx, control.publication);
    if (control.processing) await assertRuntimeControl(tx, control.processing);
    await tx`SELECT pg_advisory_xact_lock(hashtext('report_candidates'))`;
    const [existing] = await tx<{ id: number; revision: number; content: unknown; generated_at: Date }[]>`
      SELECT id, revision, content, generated_at FROM reports WHERE kind = ${kind} AND key = ${key} FOR UPDATE`;
    // Scheduled retries preserve an existing issue. Corrections use their own writer.
    if (existing) return;
    await preserveReportCalendar(tx);
    const inserted = await tx`INSERT INTO reports (kind, key, window_start, window_end, content, generated_at, first_published_at, model, origin)
      VALUES (${kind},${key},${start},${end},${tx.json(content as never)},now(),now(),${model},${model ? "model" : "rule"}) ON CONFLICT (kind,key) DO NOTHING`;
    await preserveReportCalendar(tx);
    if (inserted.count && kind === "daily") await requestReportDependents(key, [], tx);
  });
}

async function publishedEntries(kind: string, key: string): Promise<number> {
  const [row] = await sql<
    { content: { sections?: Array<{ items?: unknown[] }>; themes?: Array<{ storyRefs?: unknown[] }>; flashes?: unknown[] } }[]
  >`SELECT content FROM reports WHERE kind = ${kind} AND key = ${key}`;
  if (!row) return 0;
  const content = row.content;
  const sections = (content.sections ?? []).reduce((n: number, section: { items?: unknown[] }) => n + (section.items?.length ?? 0), 0);
  const themes = (content.themes ?? []).reduce((n: number, theme: { storyRefs?: unknown[] }) => n + (theme.storyRefs?.length ?? 0), 0);
  return sections + themes + (content.flashes?.length ?? 0);
}

/** Daily D covers [D-1 08:00, D 08:00). A judged window without selections gets a quiet issue; unjudged windows wait. */
export async function composeDaily(date: string): Promise<{ key: string; entries: number }> {
  const publication = await requireRuntimeRunning("news", ["publication"]);
  const [existing] = await sql`SELECT 1 FROM reports WHERE kind='daily' AND key=${date}`;
  if (existing) return { key: date, entries: await publishedEntries("daily", date) };
  const end = editionTime(date);
  const start = new Date(end.getTime() - 86400000);
  const prepared = await dailyDraft(date, start, end);
  if (prepared.waiting) return { key: date, entries: 0 };
  await saveReport("daily", date, start, end, prepared.content, null, { publication });
  return { key: date, entries: prepared.entries };
}

/** Published dailies prove period coverage independently of the next catch-up's transient run status. */
async function periodEvidence(startDate: string, endDateInclusive: string) {
  const period = await periodEntries(startDate, endDateInclusive);
  if (period.entries.length) return { ...period, state: "entries" as const };
  const [first] = await sql<{ key: string | null }[]>`SELECT min(key) AS key FROM reports WHERE kind='daily'`;
  if (!period.issues && first?.key && endDateInclusive < first.key) return { ...period, state: "before_first_daily" as const };
  const firstDate = first?.key && first.key > startDate ? first.key : startDate;
  const expected = (Date.parse(endDateInclusive) - Date.parse(firstDate)) / 86400000 + 1;
  // Missing dailies and entries that have lost public eligibility are not a completed quiet period.
  const quiet = !period.hasEntries && period.issues > 0 && period.issues === expected;
  return { ...period, state: quiet ? ("quiet" as const) : ("incomplete" as const) };
}

async function composePeriod(kind: "weekly" | "monthly", key: string, reason: string) {
  const { start: startDate, end: endDateInclusive, from: start, until: end } = periodWindow(kind, key);
  const publication = await requireRuntimeRunning("news", ["publication"]),
    processing = await runtimeControlSnapshot("news", ["processing"]);
  const kept = await publishedEntries(kind, key);
  if (kept > 0) return { key, entries: kept };
  const period = await periodEvidence(startDate, endDateInclusive),
    top = period.entries.slice(0, kind === "weekly" ? 20 : 30);
  if (!top.length) {
    // Recovery waits for missing inputs without retrying the whole sweep or claiming an issue was published.
    if (reason === "catch-up" || (reason === "scheduled" && period.state === "quiet")) return { key, entries: 0 };
    throw new Error(`${kind} ${key}: no daily entries in the period`);
  }
  const model = await modelFor("report");
  let written: Awaited<ReturnType<typeof writePeriod>> | null = null;
  try {
    written = await writePeriod(kind, key, startDate, endDateInclusive, top, model);
  } catch (error) {
    if (shutdownSignal.signal.aborted) throw error;
    // Failed prose never changes the already determined contents of an issue.
    console.warn(JSON.stringify({ level: "warn", msg: "report overview unavailable", kind, key, error: error instanceof Error ? error.name : "Error" }));
  }
  const content = periodContent(kind, key, startDate, endDateInclusive, period, top, written);
  await saveReport(kind, key, start, end, content, written?.model ?? null, { publication, ...(written ? { processing } : {}) });
  if (written) await completeReceipt(sql, written.receiptId);
  return { key, entries: top.length };
}

export const composeWeekly = (label: string, reason = "scheduled") => composePeriod("weekly", label, reason);
export const composeMonthly = (label: string, reason = "scheduled") => composePeriod("monthly", label, reason);

/** Current daily entries and unresolved nominations; zero qualified alone does not prove a quiet day. */
export async function dailyReportQualification(date: string) {
  const end = editionTime(date);
  const start = new Date(end.getTime() - 86400000);
  const candidates = await dailyEdition(date, start, end);
  const edition = arrangeDaily(candidates.entries);
  return { qualified: edition.main.length + edition.flashes.length, pendingSelections: candidates.stats.pendingSelections };
}

/** Read the same durable daily coverage used by period composition, without writing an issue or starting a job. */
export async function periodReportQualification(kind: "weekly" | "monthly", key: string) {
  const { start, end } = periodDates(kind, key);
  const period = await periodEvidence(start, end);
  return { qualified: period.entries.length, state: period.state };
}
const nextMonth = (key: string) => {
  const [year, month] = key.split("-").map(Number) as [number, number];
  return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, "0")}`;
};

function incompleteReport(kind: string, content: StoredReportContent) {
  try {
    if (storedReportEntries(content).some((entry) => typeof entry.itemId === "string" && entry.itemId)) return false;
    const lead = content.lead as { leadParagraph?: unknown } | null;
    return kind !== "daily" || typeof lead?.leadParagraph !== "string" || !lead.leadParagraph.trim();
  } catch {
    return true;
  }
}

/** Half-hour recovery prioritizes current editions, then older gaps within the shared write limit. */
export async function catchUpReports(now = new Date(), limit = 8): Promise<{ generated: string[] }> {
  const generated: string[] = [],
    failed: string[] = [];
  let repairs = 0;
  const dailies = await sql<{ key: string }[]>`SELECT key FROM reports WHERE kind='daily' ORDER BY key`;
  const historicalPeriods = new Set(dailies.flatMap(({ key }) => dependentPeriods(key).map((period) => `${period.kind}:${period.key}`)));
  const kinds = [
    { kind: "daily" as const, due: dueDaily(now), next: (key: string) => addDays(key, 1), compose: composeDaily },
    {
      kind: "weekly" as const,
      due: dueWeekly(now),
      next: (key: string) => isoWeekLabel(addDays(isoWeekRange(key)!.start, 7)),
      compose: (key: string) => composeWeekly(key, "catch-up"),
    },
    { kind: "monthly" as const, due: dueMonthly(now), next: nextMonth, compose: (key: string) => composeMonthly(key, "catch-up") },
  ];
  // Stored issues are read once per kind for both passes (TASK-0611; it was once per kind per pass). The first pass
  // only looks at the issue now due and the second skips that one, so what the first writes does not change the second.
  type Stored = { key: string; content: StoredReportContent; origin: string };
  const stored = new Map<string, Map<string, Stored>>();
  editions: for (const current of [true, false]) {
    for (const item of kinds) {
      let have = stored.get(item.kind);
      if (!have) {
        have = new Map((await sql<Stored[]>`SELECT key,content,origin FROM reports WHERE kind=${item.kind}`).map((row) => [row.key, row]));
        stored.set(item.kind, have);
      }
      const firstDaily = item.kind !== "daily" && dailies[0] ? addDays(dailies[0].key, -1) : await firstScheduledDaily();
      const floor = firstDaily && (item.kind === "daily" ? firstDaily : item.kind === "weekly" ? isoWeekLabel(firstDaily) : firstDaily.slice(0, 7));
      const earliest = [...have.keys()].sort()[0] ?? item.due;
      const first = current ? item.due : (floor ?? earliest);
      const daily = { key: firstDaily };
      for (let key = first; key <= item.due; key = item.next(key)) {
        if (!current && key === item.due) break;
        if (!current && item.kind !== "daily" && !have.has(key) && !historicalPeriods.has(`${item.kind}:${key}`)) continue;
        if (shutdownSignal.signal.aborted || generated.length + repairs >= limit) break editions;
        const existing = have.get(key);
        if (existing) {
          if (existing.origin !== "manual" && incompleteReport(item.kind, existing.content)) {
            const window = periodWindow(item.kind, key);
            const evidence = [`stored_report:${sha256(stableJson(existing.content))}`];
            // Retry only a newly observed damaged version; active backoff and manual review remain authoritative.
            const queued = await sql`INSERT INTO reports.reconciliation_jobs AS repair(kind,key,period_start,period_end,reason_code,evidence)
              VALUES(${item.kind},${key},${window.from},${window.until},'incomplete_edition',${sql.json(evidence)})
              ON CONFLICT(kind,key) DO UPDATE SET generation=repair.generation+1,state='pending',result=NULL,message=NULL,
                reason_code=EXCLUDED.reason_code,evidence=EXCLUDED.evidence,requested_at=now(),next_attempt_at=now(),attempts=0,lease_until=NULL
              WHERE repair.state='done' AND repair.result IN ('revised','unchanged') AND NOT repair.evidence @> EXCLUDED.evidence`;
            repairs += queued.count;
          }
          continue;
        }
        if (item.kind !== "daily" && (!daily?.key || periodDates(item.kind, key).end < daily.key)) continue;
        try {
          await item.compose(key);
          if ((await sql`SELECT 1 FROM reports WHERE kind=${item.kind} AND key=${key}`).length) generated.push(`${item.kind}:${key}`);
        } catch (error) {
          if (shutdownSignal.signal.aborted) break editions;
          failed.push(`${item.kind}:${key}`);
          console.warn(
            JSON.stringify({ level: "error", msg: "report issue failed", kind: item.kind, key, error: error instanceof Error ? error.name : "Error" }),
          );
        }
      }
    }
  }
  if (failed.length) throw new Error(`reports: ${failed.join(", ")} failed; ${generated.join(", ")} written`);
  return { generated };
}
