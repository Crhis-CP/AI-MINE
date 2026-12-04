// 运维总览 (TASK-0775): the admin's first page. It answers, in this order, "does anything need me", "how long does the
// model money last", "is the worker alive" and "what reached readers today and on each recent day". Every problem is
// the same finding the alerts send to Feishu, from the worker's last check, so nothing depends on the chat being set up. Counts and plain
// words only; the page reads them again every minute while it is in front.
import { apiFetch } from "@amp/web/extension";
import { useEffect, useRef } from "react";
import { Link, useRevalidator } from "react-router";
import { SITE } from "@amp/industry/site";
import { schemas as privateSchemas } from "@amp/contracts/http/private";
import type { z } from "zod";
import type { LoaderFunctionArgs } from "react-router";
import { adminGet } from "@amp/web/admin-extension.server";
import { AdminPage, Badge, Card, Dot, Empty, Stat, Time } from "@amp/web/admin-ui";
import { num } from "@amp/web/admin-format";

type Overview = z.infer<typeof privateSchemas.OpsOverview>;
type Problem = Overview["problems"]["items"][number];
type Counts = z.infer<typeof privateSchemas.AdminNavigationCounts>;

export const meta = () => [{ title: `运维总览 · ${SITE.name} 后台` }];
export async function loader({ request }: LoaderFunctionArgs) {
  const read = <T,>(path: string) =>
    adminGet<T>(request, path, (url, init) => apiFetch(path, { baseUrl: new URL(url).origin, headers: init.headers, signal: init.signal, method: "GET" }));
  const [overview, counts] = await Promise.all([read<unknown>("/api/admin/overview"), read<Counts>("/api/admin/nav-counts").catch(() => null)]);
  return { overview: privateSchemas.OpsOverview.parse(overview), counts };
}

const REFRESH_MS = 60_000;
/** Below this many days of money the tile turns red; below the alerts' three days it is already a reminder. */
const DAYS_BAD = 3;
const DAYS_WARN = 7;
const LEVELS: Record<Problem["level"], { label: string; hint: string; tone: "bad" | "warn" | "muted" }> = {
  now: { label: "读者受影响", hint: "现在就会影响读者，系统每小时提醒一次", tone: "bad" },
  today: { label: "今天要处理", hint: "涉及花钱或只有你能处理", tone: "warn" },
  digest: { label: "待跟进", hint: "不影响读者，可整条转给 AI 排查", tone: "muted" },
};
const ROLES: Record<string, string> = { worker: "后台任务（采集、评分、翻译）", api: "接口", web: "网页" };
/** Whole days left; zero means it runs out within the day. */
const lasts = (days: number) => (days < 1 ? "不到 1 天就会用完" : `约够 ${days} 天`);
const monthDay = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;

function ProblemRow({ p }: { p: Problem }) {
  return (
    <li className="py-3.5 first:pt-0 last:pb-0">
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={LEVELS[p.level].tone}>{LEVELS[p.level].label}</Badge>
        <span className="text-[14.5px] font-medium text-ink">{p.title}</span>
        {p.since && (
          <span className="text-[12px] text-ink-4">
            始于 <Time at={p.since} />
          </span>
        )}
      </div>
      <dl className="mt-1.5 grid gap-x-3 gap-y-0.5 text-[13px] leading-relaxed grid-cols-[3.5em_1fr]">
        {p.impact && (
          <>
            <dt className="text-ink-4">影响</dt>
            <dd className="text-ink-2">{p.impact}</dd>
          </>
        )}
        {p.heals && (
          <>
            <dt className="text-ink-4">自愈</dt>
            <dd className="text-ink-2">{p.heals}</dd>
          </>
        )}
        {p.action && (
          <>
            <dt className="text-ink-4">怎么办</dt>
            <dd className="text-ink">{p.action}</dd>
          </>
        )}
      </dl>
    </li>
  );
}

/** A count with a bar scaled to the largest value in its column; the number is always written out. */
function BarCell({ value, max, label }: { value: number; max: number; label: string }) {
  return (
    <td className="px-3 py-1.5" title={`${label} ${num(value)} 条`}>
      <div className="flex items-center gap-2">
        <span className="num w-12 shrink-0 text-right text-ink-2">{num(value)}</span>
        <span className="h-2 flex-1 rounded-full bg-bg-sunk">
          <span className="block h-2 rounded-full bg-accent" style={{ width: `${max ? Math.max(value ? 3 : 0, (value / max) * 100) : 0}%` }} />
        </span>
      </div>
    </td>
  );
}

export default function OpsOverviewPage({ loaderData }: { loaderData: Awaited<ReturnType<typeof loader>> }) {
  const { overview: o, counts } = loaderData;
  const revalidator = useRevalidator();
  const revalidate = useRef(revalidator.revalidate);
  revalidate.current = revalidator.revalidate;
  useEffect(() => {
    const timer = setInterval(() => document.visibilityState === "visible" && void revalidate.current(), REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  const urgent = o.problems.items.filter((p) => p.level !== "digest");
  const followUps = o.problems.items.filter((p) => p.level === "digest");
  const accounts = o.balance?.accounts ?? [];
  const fresh = accounts.filter((a) => !a.stale);
  const poorest = [...fresh].sort((a, b) => a.yuan - b.yuan)[0];
  const moneyTone = !poorest
    ? "warn"
    : poorest.days !== null && poorest.days < DAYS_BAD
      ? "bad"
      : poorest.days !== null && poorest.days < DAYS_WARN
        ? "warn"
        : "ok";
  const worker = o.processes?.find((p) => p.role === "worker");
  // The worker's own watchdog is not among the alert findings, so a stopped worker counts here (review of #626).
  const workerDown = o.processes !== null && !worker?.alive;
  const latest = o.days?.at(-1);
  const recent = (o.days ?? []).slice(-14).reverse();
  const maxCollected = Math.max(0, ...recent.map((d) => d.collected));
  const maxPublic = Math.max(0, ...recent.map((d) => d.public));

  const needs = urgent.length + (workerDown ? 1 : 0);
  const verdict = workerDown
    ? {
        tone: "bad" as const,
        text: `后台任务${worker ? "停了" : "没有心跳"}：采集、评分和翻译都没在跑${needs > 1 ? `；另有 ${needs - 1} 件事需要你处理` : ""}`,
      }
    : !o.problems.checked
      ? { tone: "warn" as const, text: "后台检查超过 30 分钟没有完成，下面的问题列表不代表现在的情况" }
      : urgent.length
        ? { tone: "bad" as const, text: `有 ${urgent.length} 件事需要你处理` }
        : { tone: "ok" as const, text: followUps.length ? `没有要你马上处理的事；另有 ${followUps.length} 件待跟进` : "一切正常，没有要你处理的事" };

  return (
    <AdminPage
      title="运维总览"
      subtitle={
        <>
          网站现在好不好、钱够不够、今天进了多少内容。读取于 <Time at={o.generated_at} />
          ，页面开着时每分钟自动刷新。
        </>
      }
    >
      <div
        role="status"
        className={`mb-5 flex items-center gap-3 rounded-panel px-5 py-4 ring-1 ${verdict.tone === "bad" ? "bg-hot-soft ring-hot/25" : verdict.tone === "warn" ? "bg-amber/10 ring-amber/25" : "bg-ok/10 ring-ok/20"}`}
      >
        <Dot tone={verdict.tone} />
        <span className="text-[16px] font-semibold text-ink">{verdict.text}</span>
      </div>

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="模型余额"
          tone={moneyTone}
          value={poorest ? `¥${num(poorest.yuan, 2)}` : "没读到"}
          hint={
            poorest
              ? poorest.days === null
                ? `${poorest.name}；还没有花费记录`
                : `${poorest.name}；按近 7 天用量${lasts(poorest.days)}`
              : o.balance
                ? "见下方“模型余额”说明"
                : "暂时读不到"
          }
        />
        <Stat
          label="今天新公开"
          value={o.flow_today ? num(o.flow_today.public) : "—"}
          hint={o.flow_today ? `新收到 ${num(o.flow_today.collected)} 条，新进精选 ${num(o.flow_today.selected)} 条` : "暂时读不到"}
        />
        <Stat
          label="信源（近 7 天有新内容）"
          value={latest ? `${num(latest.sources_with_new)} / ${num(latest.sources_enabled)}` : "—"}
          tone={counts?.sources ? "warn" : undefined}
          hint={
            <>
              {latest ? `${monthDay(latest.day)} 对账` : o.days ? "还没有对账记录" : "暂时读不到"}
              {counts?.sources ? `；${counts.sources} 个连续失败` : ""}
            </>
          }
        />
        <Stat
          label="后台任务"
          tone={o.processes === null ? undefined : worker?.alive ? "ok" : "bad"}
          value={o.processes === null ? "—" : worker ? (worker.alive ? "运行中" : "停了") : "没有心跳"}
          hint={
            worker ? (
              <>
                最近心跳 <Time at={worker.at} />
              </>
            ) : o.processes === null ? (
              "暂时读不到"
            ) : (
              "采集、评分和翻译都在后台任务里"
            )
          }
        />
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Card
          title="需要处理"
          right={
            <>
              {o.problems.checked_at && (
                <span>
                  检查于 <Time at={o.problems.checked_at} />
                </span>
              )}
              <Link to="/admin/runs" className="hover:text-ink">
                运行详情 →
              </Link>
            </>
          }
        >
          {!o.problems.checked ? (
            <Empty title={o.problems.checked_at ? "后台检查已过期" : "还没有后台检查记录"}>
              问题由后台任务每 10 分钟检查一次（与飞书提醒同一套）。
              {o.problems.checked_at ? (
                <>
                  最近一次完成于 <Time at={o.problems.checked_at} />
                  ，之后没有再完成；先看上方“后台任务”是否在跑，再看“运行”页的 ops.alerts。
                </>
              ) : (
                "后台任务跑过一轮后这里会列出结果。"
              )}
            </Empty>
          ) : !o.problems.items.length ? (
            <Empty title="没有问题">采集、评分、发布、报告、余额都正常。</Empty>
          ) : (
            <div className="space-y-5">
              {(["now", "today", "digest"] as const).map((level) => {
                const rows = o.problems.items.filter((p) => p.level === level);
                if (!rows.length) return null;
                return (
                  <section key={level}>
                    <h3 className="mb-2 text-[12.5px] text-ink-3">
                      {LEVELS[level].label} {rows.length} 件 · {LEVELS[level].hint}
                    </h3>
                    <ul className="divide-y divide-line">
                      {rows.map((p) => (
                        <ProblemRow key={p.key} p={p} />
                      ))}
                    </ul>
                  </section>
                );
              })}
            </div>
          )}
        </Card>

        <div className="space-y-5">
          <Card
            title="模型余额"
            right={
              <Link to="/admin/models" className="hover:text-ink">
                用量 →
              </Link>
            }
          >
            {o.balance === null ? (
              <p className="text-[13px] text-ink-3">余额暂时读不到，一分钟后自动再试。</p>
            ) : accounts.length ? (
              <ul className="space-y-3 text-[13.5px]">
                {accounts.map((a) => (
                  <li key={a.service} className="flex items-baseline justify-between gap-3">
                    <span className="text-ink-2">{a.name}</span>
                    <span className="text-right">
                      <span className={`num font-semibold ${a.stale ? "text-ink-4" : "text-ink"}`}>¥{num(a.yuan, 2)}</span>
                      <span className="block text-[12px] text-ink-4">
                        {a.stale ? (
                          <>
                            读数已过期（
                            <Time at={a.at} />）
                          </>
                        ) : a.days === null ? (
                          "还没有花费记录"
                        ) : (
                          lasts(a.days)
                        )}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[13px] leading-relaxed text-ink-3">
                还没读到余额。目前只有 DeepSeek 能自动读余额（每 30 分钟一次）；其他模型服务请到服务商后台看。
              </p>
            )}
            <p className="mt-3 border-t border-line pt-3 text-[12.5px] leading-relaxed text-ink-4">
              {!o.balance ? "" : o.balance.daily_spend === null ? "还没有花费记录。" : `近 7 天日均花费 ¥${num(o.balance.daily_spend, 2)}。`}
              不足 {DAYS_BAD} 天时上方“需要处理”和飞书都会提醒；余额用完后新内容进不了网站，充值后自动接着处理。
            </p>
          </Card>

          <Card title="服务进程">
            {o.processes === null ? (
              <p className="text-[13px] text-ink-3">进程心跳暂时读不到。</p>
            ) : o.processes.length ? (
              <ul className="space-y-2 text-[13.5px]">
                {o.processes.map((p) => (
                  <li key={p.role} className="flex items-center justify-between gap-3">
                    <span className="flex items-center gap-2 text-ink-2">
                      <Dot tone={p.alive ? "ok" : "bad"} />
                      {ROLES[p.role] ?? p.role}
                    </span>
                    <span className="text-[12px] text-ink-4">
                      {p.alive ? "正常" : "已停"} · <Time at={p.at} />
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[13px] text-ink-3">还没有任何进程报到。</p>
            )}
          </Card>
        </div>
      </div>

      <Card title="最近每天" className="mt-5" pad={false} scrollable right="来自每日对账，北京时间">
        {recent.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-[13px]">
              <caption className="sr-only">最近每天新收到、新公开、新进精选的条数和有新内容的信源数</caption>
              <thead className="text-left text-[12px] text-ink-4">
                <tr>
                  <th className="px-4 py-2 font-normal">日期</th>
                  <th className="px-3 py-2 font-normal">新收到</th>
                  <th className="px-3 py-2 font-normal">新公开</th>
                  <th className="px-3 py-2 text-right font-normal">新进精选</th>
                  <th className="px-4 py-2 text-right font-normal">有新内容的信源</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {recent.map((d) => (
                  <tr key={d.day}>
                    <td className="num whitespace-nowrap px-4 py-1.5 text-ink-2">{monthDay(d.day)}</td>
                    <BarCell value={d.collected} max={maxCollected} label="新收到" />
                    <BarCell value={d.public} max={maxPublic} label="新公开" />
                    <td className="num px-3 py-1.5 text-right text-ink-2">{num(d.selected)}</td>
                    <td className="num px-4 py-1.5 text-right text-ink-2">
                      {num(d.sources_with_new)} / {num(d.sources_enabled)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-5">
            {o.days === null ? (
              <Empty title="暂时读不到">对账记录这次没读出来，一分钟后自动再试。</Empty>
            ) : (
              <Empty title="还没有对账记录">每天早上的对账任务跑过一次后，这里会列出每天的数字。</Empty>
            )}
          </div>
        )}
      </Card>
    </AdminPage>
  );
}
