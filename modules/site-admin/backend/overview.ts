// 运维总览 (TASK-0775): the admin's first page in one read. Each part is read through the module that owns it, so this
// file holds no query of its own; one part failing leaves the rest standing and says so instead of showing a zero.
import { beijingDate, beijingMidnight } from "@amp/contracts/time";
import type { OpsOverview, OpsProblem } from "@amp/contracts/http/private";
import { collectFindings, providerName } from "@amp/backend/operations/alerts";
import { processHeartbeats } from "@amp/backend/operations/heartbeat";
import { accountDaysLeft, flowBetween, reconcileHistory, recentDailySpend } from "@amp/backend/operations/reconcile";

/** The full check of what is wrong runs every ten minutes in the worker; a page waits for it at most this long. */
export const PROBLEMS_TIMEOUT_MS = 10_000;
const LEVEL_ORDER = { now: 0, today: 1, digest: 2 } as const;

const warn = (msg: string, error: unknown) =>
  console.warn(JSON.stringify({ level: "warn", msg, error: (error instanceof Error ? error.message : String(error)).slice(0, 300) }));

async function problems(now: number): Promise<OpsOverview["problems"]> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const found = await Promise.race([
      collectFindings(now),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("problem check timed out")), PROBLEMS_TIMEOUT_MS);
      }),
    ]);
    const items: OpsProblem[] = found
      .map((f) => ({
        key: f.key,
        level: f.level,
        title: f.title,
        impact: f.impact ?? null,
        heals: f.heals ?? null,
        action: f.action ?? null,
        since: f.since && Number.isFinite(f.since.getTime()) ? f.since.toISOString() : null,
      }))
      .sort((a, b) => LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level] || (a.since ?? "").localeCompare(b.since ?? ""))
      .slice(0, 200);
    return { checked: true, items };
  } catch (error) {
    warn("overview problem check failed", error);
    return { checked: false, items: [] };
  } finally {
    clearTimeout(timer);
  }
}

/** One part of the page: its failure is logged and the part is null, never the whole page down or shown as zero. */
const part = <T>(name: string, read: Promise<T>): Promise<T | null> =>
  read.catch((error: unknown) => {
    warn(`overview ${name} unreadable`, error);
    return null;
  });

export async function opsOverview(now = Date.now()): Promise<OpsOverview> {
  const today = beijingDate(now);
  const [found, balance, processes, flowToday, history] = await Promise.all([
    problems(now),
    part(
      "balance",
      Promise.all([accountDaysLeft(now), recentDailySpend(now)]).then(([accounts, daily]) => ({
        daily_spend: daily === null ? null : Math.round(daily * 100) / 100,
        accounts: accounts.slice(0, 20).map((a) => ({
          service: a.service,
          name: providerName(a.service),
          yuan: a.yuan,
          at: new Date(a.at).toISOString(),
          stale: a.stale,
          days: a.days === null ? null : Math.max(0, a.days),
        })),
      })),
    ),
    part(
      "heartbeats",
      processHeartbeats(now).then((rows) => rows.slice(0, 20).map((p) => ({ role: p.role, alive: p.alive, at: p.at.toISOString(), release: p.release }))),
    ),
    part("flow", flowBetween(beijingMidnight(today), new Date(now))),
    part(
      "history",
      reconcileHistory().then((rows) =>
        rows.slice(-30).map((d) => ({
          day: d.day,
          collected: d.flow.collected,
          public: d.flow.public,
          selected: d.flow.selected,
          sources_enabled: d.sources.enabled,
          sources_with_new: d.sources.withNew,
        })),
      ),
    ),
  ]);
  return { generated_at: new Date(now).toISOString(), today, problems: found, balance, processes, flow_today: flowToday, days: history };
}
