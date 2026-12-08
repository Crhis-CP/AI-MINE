// The daily reconciliation: one message every morning with the numbers that say whether the site did its job
// yesterday. It answers what used to be asked by hand before each release (how many sources are silent and why,
// what was collected and what reached readers, whether translations keep up, how long the model accounts last),
// so the Owner sees a drift the day it starts, not when a reader notices. Read-only; no model, no network.
// The alerts (alerts.ts) tell of single things that broke; this is the whole picture, sent whether or not
// anything broke. Each number is read through the module that owns the table; this file only puts them together.
import { addDays, beijingDate, beijingMidnight } from "@amp/contracts/time";
import { sql } from "../db.ts";
import { beijingDay, beijingStamp, sendAlert } from "../notify/feishu.ts";
import { sourceIdsOnLane } from "../admin/sources.ts";
import { countDiscovered } from "../content/materials.ts";
import { scoredRelevantArticles } from "../enrichment/records.ts";
import { queueOperationalSnapshot } from "../jobs/operational-snapshot.ts";
import { articleLinkCoverage } from "../pipeline/entities/store.ts";
import type { DatelineKind } from "../pipeline/understand/dateline.ts";
import { articleCheckSummary, articleObserveEnabled, observeQueue } from "../pipeline/understand/observe.ts";
import { type AccountDaysLeft, accountDaysLeft, platformBills } from "../providers/account-balance.ts";
// The admin overview (TASK-0775) reads the model money through this module: the backend package takes no new exports.
export { accountDaysLeft, recentDailySpend } from "../providers/account-balance.ts";
import { type FreshnessRow, freshnessRows, notPublicAmong, publicationFlow, translationLag } from "../publication/items.ts";
import { countUnjudgedPublications } from "../publication/publish.ts";
import type { PlatformBill } from "../providers/balance-ledger.ts";
import { accountOutHours, recordedSpend } from "../providers/receipts.ts";
import { type ShadowHeadline, shadowHeadline } from "../pipeline/events/agreement.ts";
import { sourceHealth } from "../sources/health.ts";

/**
 * Why a source brought nothing in seven days, in the order the reasons are tried. "quiet" is said only of a source whose
 * usual rhythm is known and not exceeded; without enough history to know the rhythm the cause is "unknown", not assumed.
 */
export const SILENCE_REASONS = ["failing", "waiting", "unstable", "overdue", "unknown", "quiet"] as const;
export type SilenceReason = (typeof SILENCE_REASONS)[number];
const REASON_ZH: Record<SilenceReason, string> = {
  failing: "连续抓取失败",
  waiting: "被源站限流或在等待",
  unstable: "时好时坏",
  overdue: "按平时节奏早该更新",
  unknown: "历史太短，还看不出规律",
  quiet: "来源本身没更新",
};

export interface Reconciliation {
  /** The Beijing day the numbers are about (yesterday of the run). */
  day: string;
  sources: { enabled: number; withNew: number; silent: Record<SilenceReason, number> };
  /**
   * Collected: new reports found that day, history imports left out. Public: reports first shown to readers that day.
   * Selected: reports first shown as selected that day, which may have become public on an earlier day.
   */
  flow: { collected: number; public: number; selected: number; scoredNotPublic: number };
  /** Foreign-language reports shown with their full text, public for more than an hour, and those among them without a finished Chinese translation. */
  translation: { due: number; missing: number };
  /** Each model account's latest reading; for a fresh one, the days it lasts at the recent daily spend. */
  balance: AccountDaysLeft[];
  /**
   * The platform's bill against our receipts, per paid service (TASK-0782). Absent in days stored before it existed;
   * empty when nothing was read or billed.
   */
  bill?: BillCheck[];
  /** E0: news items on the site now without a judgement that admits them (publish.ts countUnjudgedPublications); null when unreadable. */
  unjudgedPublic?: number | null;
  /** On Mondays, the week before: how long after the source items reached readers (TASK-0782). */
  freshness?: Freshness | null;
  /** The event rules in shadow (pipeline/events/agreement.ts); null when they wrote nothing that day or could not be read. */
  shadow?: ShadowHeadline | null;
  /** The per-article shadow, which changes nothing readers see. Absent in days stored before it existed. */
  articleChecks?: ArticleCheckCounts;
}

/**
 * The per-article shadow's numbers for a day (pipeline/understand/observe.ts), or `unreadable` when reading them failed,
 * which never costs the rest of the message. `judged`: articles with a checkable judgement that day; `checked`: those
 * with a check; `linked`: those with at least one company found; `library`: entities in the library (0: not seeded).
 * Only the soft figure class is counted: the hard one is left out until a labelled sample shows how often it is right
 * (design L, review F7).
 */
export type ArticleCheckCounts =
  | { unreadable: true }
  | {
      /** Whether the switch (observe.articles) was on when the numbers were read. */
      on: boolean;
      judged: number;
      checked: number;
      linked: number;
      library: number;
      softFlags: number;
      softArticles: number;
      datelines: Record<DatelineKind, number>;
      /** Failed jobs the shadow's queue still keeps (pg-boss keeps finished jobs a week); null when the queue was not read. */
      failedJobs: number | null;
    };

/** Off by more than this share of the platform's figure, and by more than BILL_TOLERANCE_YUAN, the two do not agree. */
export const BILL_TOLERANCE_SHARE = 0.05;
export const BILL_TOLERANCE_YUAN = 0.5;

export interface BillCheck {
  service: string;
  /** Yuan the platform took (balance drops); null when its readings do not cover the day. */
  platform: number | null;
  /** Yuan our receipts say. */
  ours: number;
  /** Calls whose outcome we do not know: billed or not, they are not in `ours`. */
  unknownCalls: number;
  /** Yuan put on the account that day; a drop in the same half hour as a top-up is hidden by it. */
  topped: number;
  verdict: "match" | "mismatch" | "unread";
  /** Why the platform's side is missing (verdict unread). */
  gap: string | null;
}

/** The platform's bill against ours, per service that either side knows of. Pure. */
export function compareBills(platform: Record<string, PlatformBill>, ours: Record<string, { yuan: number; unknownCalls: number }>): BillCheck[] {
  const services = [...new Set([...Object.keys(platform), ...Object.keys(ours)])].sort();
  const out: BillCheck[] = [];
  for (const service of services) {
    const p = platform[service];
    const o = ours[service] ?? { yuan: 0, unknownCalls: 0 };
    // A provider whose balance cannot be read has nothing to compare; it is left out rather than shown unread every day.
    if (!p) continue;
    const yuan = Math.round(o.yuan * 100) / 100;
    if (p.spent === null) {
      out.push({ service, platform: null, ours: yuan, unknownCalls: o.unknownCalls, topped: p.topped, verdict: "unread", gap: p.gap });
      continue;
    }
    const off = Math.abs(p.spent - yuan);
    const verdict = off > BILL_TOLERANCE_YUAN && off > p.spent * BILL_TOLERANCE_SHARE ? "mismatch" : "match";
    out.push({ service, platform: p.spent, ours: yuan, unknownCalls: o.unknownCalls, topped: p.topped, verdict, gap: null });
  }
  return out;
}

/** Items are late when they reach readers more than this after the source published (the Owner's two days). */
export const FRESH_MS = 48 * 3600_000;

export interface Freshness {
  /** First and last Beijing day of the week. */
  from: string;
  to: string;
  /** News items first public that week. */
  total: number;
  /** Their source gave no date. */
  unknownTime: number;
  onTime: number;
  /** Late, by why: old material brought in on purpose; found by us more than two days after the source; waiting on an empty model account; slow on our side. */
  late: { imported: number; foundLate: number; balance: number; slow: number };
  /** On time among those that count (source time known; neither imported nor waiting on money), null when none count. */
  share: number | null;
  /** Median hours from source to readers among those that count. */
  medianHours: number | null;
}

/** The week's lateness, from its rows and the hours the model account was empty. Pure. */
export function freshnessOf(rows: readonly FreshnessRow[], outHours: ReadonlySet<number>, from: string, to: string): Freshness {
  const late = { imported: 0, foundLate: 0, balance: 0, slow: 0 };
  let unknownTime = 0,
    onTime = 0;
  const counted: number[] = [];
  const waitedOnMoney = (a: Date, b: Date) => {
    for (let h = Math.floor(a.getTime() / 3600_000) * 3600_000; h < b.getTime(); h += 3600_000) if (outHours.has(h)) return true;
    return false;
  };
  for (const r of rows) {
    if (!r.sourceAt) {
      unknownTime++;
      continue;
    }
    const delay = r.publicAt.getTime() - r.sourceAt.getTime();
    if (delay <= FRESH_MS) {
      onTime++;
      if (!r.imported) counted.push(delay);
      continue;
    }
    if (r.imported) late.imported++;
    else if (r.discoveredAt.getTime() - r.sourceAt.getTime() > FRESH_MS) {
      late.foundLate++;
      counted.push(delay);
    } else if (waitedOnMoney(r.discoveredAt, r.publicAt)) late.balance++;
    else {
      late.slow++;
      counted.push(delay);
    }
  }
  counted.sort((a, b) => a - b);
  const countedOnTime = counted.filter((d) => d <= FRESH_MS).length;
  const mid = counted.length ? (counted[(counted.length - 1) >> 1]! + counted[counted.length >> 1]!) / 2 : null;
  return {
    from,
    to,
    total: rows.length,
    unknownTime,
    onTime,
    late,
    share: counted.length ? countedOnTime / counted.length : null,
    medianHours: mid === null ? null : Math.round((mid / 3600_000) * 10) / 10,
  };
}

/** The shadow's numbers, each read through the module that owns it; any failure is logged and told in one line. */
async function articleCheckCounts(start: Date, end: Date): Promise<ArticleCheckCounts> {
  try {
    const on = await articleObserveEnabled({ maxAgeMs: 0 });
    const checks = await articleCheckSummary(start, end);
    const coverage = await articleLinkCoverage(checks.articles);
    let failedJobs: number | null = null;
    try {
      const queues = (await queueOperationalSnapshot()) as unknown as Array<{ name: string; state: string; count: number }>;
      failedJobs = queues.find((row) => row.name === observeQueue.name && row.state === "failed")?.count ?? 0;
    } catch (error) {
      console.warn(
        JSON.stringify({ level: "warn", msg: "article check queue unreadable", error: (error instanceof Error ? error.message : String(error)).slice(0, 300) }),
      );
    }
    return {
      on,
      judged: checks.judged,
      checked: checks.articles.length,
      linked: coverage.linked,
      library: coverage.library,
      softFlags: checks.softFlags,
      softArticles: checks.softArticles,
      datelines: checks.datelines,
      failedJobs,
    };
  } catch (error) {
    console.warn(
      JSON.stringify({ level: "warn", msg: "article check counts unreadable", error: (error instanceof Error ? error.message : String(error)).slice(0, 300) }),
    );
    return { unreadable: true };
  }
}

export async function reconcile(now = Date.now()): Promise<Reconciliation> {
  const today = beijingDate(now),
    day = addDays(today, -1),
    start = beijingMidnight(day),
    end = beijingMidnight(today);

  const groups = await sourceHealth(now);
  const silent: Record<SilenceReason, number> = { failing: 0, waiting: 0, unstable: 0, overdue: 0, unknown: 0, quiet: 0 };
  // sourceHealth measures the rhythm only of sources older than its seven-day window; a newer one has no rhythm yet.
  const measuredBefore = now - 7 * 86400_000;
  let enabled = 0,
    withNew = 0;
  for (const group of groups) {
    const ids = (rows: ReadonlyArray<{ id: string }>) => new Set(rows.map((s) => s.id));
    const failing = ids(group.failing),
      waiting = ids(group.waiting),
      unstable = ids(group.unstable),
      overdue = ids(group.overdue),
      unknown = ids(group.unknown);
    for (const source of group.sources) {
      enabled++;
      if (source.discoveries > 0) {
        withNew++;
        continue;
      }
      const reason: SilenceReason = failing.has(source.id)
        ? "failing"
        : waiting.has(source.id)
          ? "waiting"
          : unstable.has(source.id)
            ? "unstable"
            : overdue.has(source.id)
              ? "overdue"
              : unknown.has(source.id) || source.created_at.getTime() >= measuredBefore
                ? "unknown"
                : "quiet";
      silent[reason]++;
    }
  }

  const [{ collected, ...shown }, scored] = await Promise.all([flowBetween(start, end), scoredRelevantArticles(start, end)]);
  const scoredNotPublic = await notPublicAmong(scored);
  // A report needs an hour to be translated before it counts as late.
  const translation = await translationLag(start, new Date(Math.min(end.getTime(), now - 3600_000)));
  const balance = await accountDaysLeft(now);
  // The shadow's numbers never hold up the message: unreadable, they are left out and the reason is logged.
  const shadow = await shadowHeadline(start, end).catch((error: unknown) => {
    console.error("[reconcile] event shadow numbers unavailable:", error);
    return null;
  });
  const articleChecks = await articleCheckCounts(start, end);
  // The three external checks never hold up the message either: unreadable, each is left out and logged.
  const warn = (what: string) => (error: unknown) => {
    console.warn(JSON.stringify({ level: "warn", msg: `${what} unreadable`, error: (error instanceof Error ? error.message : String(error)).slice(0, 300) }));
    return null;
  };
  const bill = await Promise.all([platformBills(day), recordedSpend(start, end)])
    .then(([platform, ours]) => compareBills(platform, ours))
    .catch(warn("model bill"));
  const unjudgedPublic = await countUnjudgedPublications().catch(warn("unjudged publications"));
  // Monday's message carries the week that ended on Sunday.
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  const freshness =
    weekday === 0
      ? await (async () => {
          const from = addDays(day, -6),
            weekStart = beijingMidnight(from);
          // A report public this week may have waited since long before it; two weeks of empty-account hours cover it.
          const [rows, hours] = await Promise.all([freshnessRows(weekStart, end), accountOutHours(new Date(weekStart.getTime() - 14 * 86400_000), end)]);
          return freshnessOf(rows, hours, from, day);
        })().catch(warn("freshness"))
      : undefined;

  return {
    day,
    sources: { enabled, withNew, silent },
    flow: { collected, public: shown.public, selected: shown.selected, scoredNotPublic },
    translation,
    balance,
    shadow: shadow?.rows ? shadow : null,
    articleChecks,
    bill: bill ?? undefined,
    unjudgedPublic,
    ...(freshness !== undefined ? { freshness } : {}),
  };
}

/** New reports found (history imports left out), first shown to readers, and first shown as selected between two times. */
export async function flowBetween(start: Date, end: Date): Promise<{ collected: number; public: number; selected: number }> {
  const [collected, shown] = await Promise.all([sourceIdsOnLane("news").then((ids) => countDiscovered(ids, start, end)), publicationFlow(start, end)]);
  return { collected, public: shown.public, selected: shown.selected };
}

const percent = (part: number, whole: number) => (whole ? `${Math.round((part / whole) * 100)}%` : "0%");

/** A stale reading is told as what it is, the last figure read and when, never as today's money. */
function balanceLine(b: AccountDaysLeft): string {
  if (b.stale) {
    const when = Number.isFinite(Date.parse(b.at)) ? `（${beijingStamp(b.at)}）` : "";
    return `模型余额 ${b.service}：最新余额没读到，上次读到的是 ${b.yuan.toFixed(0)} 元${when}，这个读数已过期`;
  }
  const lasts = b.days === null ? "" : b.days < 1 ? "，按近 7 天的用量不到 1 天就会用完" : `，按近 7 天的用量约够 ${b.days} 天`;
  return `模型余额 ${b.service}：${b.yuan.toFixed(0)} 元${lasts}`;
}

/** Below this share of the day's judged articles checked, the shadow is said to be behind. */
const CHECKED_SHARE = 0.9;

/**
 * The per-article shadow in a few lines, counts only. With the switch off it says so, so a stopped check never looks
 * like one that broke; with it on, a check that falls behind the day's judgements or leaves failed jobs is pointed out.
 * The soft figure class is what the check is unsure of; the hard class stays out of the message (design L, review F7).
 */
function articleCheckLines(c: Reconciliation["articleChecks"]): string[] {
  if (!c) return [];
  if ("unreadable" in c) return ["单篇核对：今天的计数读取失败（不影响上面的数字），见 worker 日志"];
  if (!c.on) return ["单篇核对：开关关着（observe.articles），没有核对"];
  const lines: string[] = [];
  if (c.judged || c.checked)
    lines.push(
      `单篇核对（只记录，读者看不到）：昨天判断 ${c.judged} 条，核对了 ${c.checked} 条，认出至少一家公司的 ${c.linked} 条（${percent(c.linked, c.checked)}）${c.library ? "" : "；公司库还没导入，认出的公司没有存下"}`,
    );
  const behind = c.checked < c.judged * CHECKED_SHARE;
  if (behind || c.failedJobs) {
    const what = [
      ...(behind ? [`开关开着，昨天判断的 ${c.judged} 条只核对了 ${c.checked} 条`] : []),
      ...(c.failedJobs ? [`队列里有 ${c.failedJobs} 个失败任务`] : []),
    ];
    lines.push(`单篇核对需要看一下：${what.join("；")}，见后台“运行”页和 worker 日志`);
  }
  if (c.checked)
    lines.push(
      `数字核对（只标记，不改稿）：程序拿不准的数字或日期 ${c.softFlags} 处（${c.softArticles} 条）`,
      `电头：新闻稿 ${c.datelines.release_wire} 条，通讯社 ${c.datelines.news_agency} 条，只写地点和日期 ${c.datelines.unmarked} 条`,
    );
  return lines;
}

const yuan = (n: number) => `${n.toFixed(2)} 元`;

/** The platform's bill against ours, one line a service; a mismatch says what to do. */
function billLine(b: BillCheck): string {
  const name = b.service === "deepseek" ? "DeepSeek" : b.service;
  const unknown = b.unknownCalls ? `；另有 ${b.unknownCalls} 次调用不知道是否扣费，没算进我们的数` : "";
  const topped = b.topped > 0 ? `；当天充值 ${yuan(b.topped)}，充值那半小时的扣费看不出来，平台数可能偏少` : "";
  if (b.verdict === "unread") return `模型账单 ${name}：平台扣了多少今天算不出（${b.gap ?? "余额读数不全"}），我们记账 ${yuan(b.ours)}${unknown}`;
  const off = b.platform! - b.ours;
  const share = b.platform! > 0 ? `，差 ${Math.round((Math.abs(off) / b.platform!) * 100)}%` : "";
  if (b.verdict === "match") return `模型账单 ${name}：平台扣 ${yuan(b.platform!)}，我们记账 ${yuan(b.ours)}，对得上${unknown}${topped}`;
  return `⚠️ 模型账单 ${name} 对不上：平台扣 ${yuan(b.platform!)}，我们记账 ${yuan(b.ours)}，${off > 0 ? "平台多扣" : "我们多记"} ${yuan(Math.abs(off))}${share}；请到${b.service === "deepseek" ? " DeepSeek 开放平台的用量页" : "服务商后台"}核对单价和调用次数${unknown}${topped}`;
}

/** The week's lateness in two lines: the share on time, then where the late ones came from. */
function freshnessLines(f: Freshness): string[] {
  const when = `${Number(f.from.slice(5, 7))}月${Number(f.from.slice(8))}日～${Number(f.to.slice(5, 7))}月${Number(f.to.slice(8))}日`;
  if (!f.total) return [`时效周报（${when}）：这周没有新公开的资讯`];
  const lateTotal = f.late.imported + f.late.foundLate + f.late.balance + f.late.slow;
  const share =
    f.share === null
      ? "没有可算的稿"
      : `${Math.round(f.share * 1000) / 10}% 在原发布后两天内上站（目标 95%）${f.medianHours === null ? "" : `，一般晚 ${f.medianHours} 小时`}`;
  return [
    `时效周报（${when}）：新公开 ${f.total} 条，${share}`,
    `晚于两天的 ${lateTotal} 条：我们发现时已过两天 ${f.late.foundLate}，发现及时但处理慢 ${f.late.slow}，模型欠费积压 ${f.late.balance}（不算），新信源首次导入旧稿 ${f.late.imported}（不算）；来源没写日期 ${f.unknownTime} 条不算`,
  ];
}

/** The message, in the Owner's words: what readers got, what did not arrive, what needs money. */
export function reconcileLines(r: Reconciliation): string[] {
  const silentTotal = SILENCE_REASONS.reduce((n, reason) => n + r.sources.silent[reason], 0);
  const reasons = SILENCE_REASONS.filter((reason) => r.sources.silent[reason] > 0).map((reason) => `${REASON_ZH[reason]} ${r.sources.silent[reason]}`);
  // The three counts of the first line are separate events; none is worded as a part of another.
  const lines = [
    `读者昨天看到：新公开 ${r.flow.public} 条，新进精选 ${r.flow.selected} 条；当天新收到 ${r.flow.collected} 条（不含历史补录）`,
    `信源：开着 ${r.sources.enabled} 个，近 7 天有新内容的 ${r.sources.withNew} 个，没有新内容的 ${silentTotal} 个${reasons.length ? `（${reasons.join("；")}）` : ""}`,
  ];
  if (r.flow.scoredNotPublic > 0) lines.push(`评过分、合格但没有公开：${r.flow.scoredNotPublic} 条`);
  lines.push(
    r.translation.due
      ? `译文：该有中文译文的外文稿 ${r.translation.due} 条，还没有的 ${r.translation.missing} 条（${percent(r.translation.missing, r.translation.due)}）`
      : "译文：昨天没有需要翻译的外文稿",
  );
  lines.push(...articleCheckLines(r.articleChecks));
  if (r.unjudgedPublic !== undefined)
    lines.push(
      r.unjudgedPublic === null
        ? "未判断就公开（E0）：今天没读到"
        : r.unjudgedPublic === 0
          ? "未判断就公开（E0）：0 条"
          : `⚠️ 未判断就公开（E0）：${r.unjudgedPublic} 条在网站上还没走完筛选和评分；每分钟的扫尾会撤下，明天还在就要查`,
    );
  lines.push(...r.balance.map(balanceLine));
  lines.push(...(r.bill ?? []).map(billLine));
  if (r.freshness) lines.push(...freshnessLines(r.freshness));
  if (r.shadow)
    lines.push(
      `事件新规则试运行（读者看不到）：归组 ${r.shadow.rows} 篇，其中按规则试判 ${r.shadow.judged} 篇；判为同一件事 ${r.shadow.sameFact} 篇，与现在的归组一致 ${r.shadow.agree} 篇；` +
        `仍待模型判断 ${r.shadow.undecided} 篇（${percent(r.shadow.undecided, r.shadow.judged)}）；估计切换后这 ${r.shadow.rows} 篇至少调用模型 ${r.shadow.forecast} 次；另有复核和事件合并的调用，取决于模型回答；现网调用过模型的 ${r.shadow.liveCalled} 篇${r.shadow.otherModeRows ? `；另有 ${r.shadow.otherModeRows} 篇按另一种比较方式记录，未计入` : ""}`,
    );
  return lines;
}

const HISTORY_SETTING = "reconcile.daily";
const HISTORY_DAYS = 30;

/** A day as kept in the history: its numbers, and whether the message about them went out. */
export type StoredDay = Reconciliation & { sent: boolean };

/** The stored days, oldest first, for the admin overview (TASK-0775); an unreadable or missing history is empty. */
export async function reconcileHistory(): Promise<StoredDay[]> {
  const [row] = await sql<{ value: StoredDay[] }[]>`SELECT value FROM settings WHERE key = ${HISTORY_SETTING}`;
  return Array.isArray(row?.value) ? [...row.value].sort((a, b) => a.day.localeCompare(b.day)) : [];
}

/**
 * Every morning: compute, keep the last thirty days for comparison, and send. The day is stored before sending, marked
 * unsent, so a Feishu failure never loses the numbers. The error fails the job; the queue retries it once at once, and
 * any later run for the same day sends the message. Nothing else runs it again that day (the schedule fires once), so
 * after a longer outage the day stays stored and unsent. A day already sent is not sent again. With sending switched
 * off the day stays unsent and goes out if a later run that day finds sending on.
 */
export async function sendReconcile(now = Date.now()): Promise<{ day: string; sent: boolean }> {
  const result = await reconcile(now);
  const [row] = await sql<{ value: StoredDay[] }[]>`SELECT value FROM settings WHERE key = ${HISTORY_SETTING}`;
  const history = Array.isArray(row?.value) ? row.value : [];
  if (history.some((entry) => entry.day === result.day && entry.sent)) return { day: result.day, sent: false };
  // The numbers just computed replace an unsent entry of the same day, so what is stored is what the message says.
  const store = async (sent: boolean) => {
    const kept = [...history.filter((entry) => entry.day !== result.day), { ...result, sent }].sort((a, b) => a.day.localeCompare(b.day)).slice(-HISTORY_DAYS);
    await sql`INSERT INTO settings(key, value, updated_by) VALUES(${HISTORY_SETTING}, ${sql.json(kept as never)}, 'reconcile')
      ON CONFLICT(key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`;
  };
  await store(false);
  const sent = (await sendAlert(`📊 每日对账 · ${beijingDay(beijingMidnight(result.day))}`, reconcileLines(result))) === "sent";
  if (sent) await store(true);
  return { day: result.day, sent };
}
