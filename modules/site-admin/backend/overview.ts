// 运维总览 (TASK-0775): the admin's first page in one read. Each part is read through the module that owns it, so this
// file holds no query of its own; one part failing leaves the rest standing and says so instead of showing a zero.
import { beijingDate, beijingMidnight } from "@amp/contracts/time";
import { type OpsOverview, OpsProblem } from "@amp/contracts/http/private";
import { latestAlertCheck, providerName } from "@amp/backend/operations/alerts";
import { processHeartbeats } from "@amp/backend/operations/heartbeat";
import { accountDaysLeft, modelSpendDays, recentDailySpend } from "@amp/backend/providers/account-balance";
import { flowBetween, reconcileHistory } from "@amp/backend/operations/reconcile";
import { JURISDICTIONS } from "@amp/industry/jurisdictions";
import { sourceStandings } from "./source-pipeline/run.ts";

/** The worker checks every ten minutes; a last completed check older than this says nothing about now. */
export const CHECK_STALE_MS = 30 * 60_000;
/** Days of model spend shown; the balance day ledger keeps 31. */
const SPEND_DAYS = 14;
const LEVEL_ORDER = { now: 0, today: 1, digest: 2 } as const;

const warn = (msg: string, error: unknown) =>
  console.warn(JSON.stringify({ level: "warn", msg, error: (error instanceof Error ? error.message : String(error)).slice(0, 300) }));

/**
 * What is wrong, as the worker's last completed alert check found it. The api never runs the check itself: some checks
 * depend on the worker's own configuration (backups, the body reader), and a page refresh must not start a full check.
 */
async function problems(now: number): Promise<OpsOverview["problems"]> {
  try {
    const last = await latestAlertCheck();
    const checkedAt = last ? last.at.toISOString() : null;
    if (!last?.findings || now - last.at.getTime() > CHECK_STALE_MS) return { checked: false, checked_at: checkedAt, items: [] };
    const items: OpsProblem[] = last.findings
      .filter((f): f is OpsProblem => OpsProblem.safeParse(f).success)
      .sort((x, y) => LEVEL_ORDER[x.level] - LEVEL_ORDER[y.level] || (x.since ?? "").localeCompare(y.since ?? ""))
      .slice(0, 200);
    return { checked: true, checked_at: checkedAt, items };
  } catch (error) {
    warn("overview problem check unreadable", error);
    return { checked: false, checked_at: null, items: [] };
  }
}

const NAMES = new Map(JURISDICTIONS.map((j) => [j.id, j.name_zh]));
const countryName = (code: string | null) => (code === null ? "未登记国家" : (NAMES.get(code) ?? code));

/** One part of the page: its failure is logged and the part is null, never the whole page down or shown as zero. */
const part = <T>(name: string, read: Promise<T>): Promise<T | null> =>
  read.catch((error: unknown) => {
    warn(`overview ${name} unreadable`, error);
    return null;
  });

export async function opsOverview(now = Date.now()): Promise<OpsOverview> {
  const today = beijingDate(now);
  const [found, balance, processes, flowToday, history, sourcesPart, spend] = await Promise.all([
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
          granted: a.granted ?? null,
          topped_up: a.topped_up ?? null,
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
    part(
      "sources",
      sourceStandings(now).then((s) => ({
        ...s,
        countries: s.countries.slice(0, 300).map((c) => ({ ...c, name: countryName(c.country) })),
        pipeline: { ...s.pipeline, parked_reasons: s.pipeline.parked_reasons.slice(0, 30) },
      })),
    ),
    part(
      "model spend",
      accountDaysLeft(now).then((accounts) =>
        Promise.all(
          accounts
            .slice(0, 20)
            .map(async (a) => ({ service: a.service, name: providerName(a.service), days: await modelSpendDays(a.service, SPEND_DAYS, now) })),
        ),
      ),
    ),
  ]);
  return {
    generated_at: new Date(now).toISOString(),
    today,
    problems: found,
    balance,
    processes,
    flow_today: flowToday,
    days: history,
    model_spend: spend,
    sources: sourcesPart,
  };
}
