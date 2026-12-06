// 运维总览 · 信源 (TASK-0776): how many news sources are running and fetching well, which ones have problems right
// now (the worker's check, the same as the alerts), each country next to its candidates, and where adding new sources
// stands. The Owner should see at a glance whether there are too few sources and whether they keep working.
import { Link } from "react-router";
import type { z } from "zod";
import type { schemas as privateSchemas } from "@amp/contracts/http/private";
import { Badge, Card, Dot, Empty } from "@amp/web/admin-ui";
import { num } from "@amp/web/admin-format";
import { troubledSources } from "./overview-sources-read.ts";

type Overview = z.infer<typeof privateSchemas.OpsOverview>;
type Sources = NonNullable<Overview["sources"]>;

const MODES: Record<Sources["pipeline"]["mode"], { label: string; tone: "ok" | "warn" | "muted"; text: string }> = {
  off: { label: "没开", tone: "muted", text: "候选不会被探测，也不会加进来。打开后程序自动探测、试运行，达标的转正进网站。" },
  trial: { label: "只试运行", tone: "warn", text: "候选会被探测并试运行（只采集，不花模型费），但不会转正进网站。" },
  on: { label: "开着", tone: "ok", text: "候选自动探测、试运行 7 天，达标的转正进网站。" },
};
const SHOWN_TROUBLED = 8;

/** One stacked bar: fetching fine, failing, not yet known; each part also written out. */
function HealthBar({ health }: { health: Sources["health"] }) {
  const total = health.ok + health.failing + health.other;
  const width = (n: number) => `${total ? (n / total) * 100 : 0}%`;
  return (
    <div>
      <div className="flex h-2.5 overflow-hidden rounded-full bg-bg-sunk" aria-hidden>
        <span className="block h-full bg-ok" style={{ width: width(health.ok) }} />
        <span className="block h-full bg-hot" style={{ width: width(health.failing) }} />
        <span className="block h-full bg-amber/70" style={{ width: width(health.other) }} />
      </div>
      <p className="mt-1.5 flex flex-wrap gap-x-4 text-[12.5px] text-ink-3">
        <span>
          <Dot tone="ok" /> 抓取正常 {num(health.ok)}
        </span>
        <span>
          <Dot tone="bad" /> 连续失败 {num(health.failing)}
        </span>
        <span>
          <Dot tone="warn" /> 不稳定或还没抓过 {num(health.other)}
        </span>
      </p>
    </div>
  );
}

export function SourcesCard({ sources, problems }: { sources: Overview["sources"]; problems: Overview["problems"] }) {
  const troubled = troubledSources(problems);
  return (
    <Card
      title="信源"
      className="mt-5"
      right={
        <Link to="/admin/sources" className="hover:text-ink">
          信源列表 →
        </Link>
      }
    >
      {sources === null ? (
        <Empty title="暂时读不到">信源数字这次没读出来，一分钟后自动再试。</Empty>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          <div className="space-y-5">
            <section>
              <p className="text-[14px] text-ink-2">
                在跑的资讯信源 <span className="num text-[20px] font-semibold text-ink">{num(sources.uses.editorial + sources.uses.hot_signal)}</span> 个
                <span className="ml-2 text-[12.5px] text-ink-4">
                  编辑内容 {num(sources.uses.editorial)}，热度信号 {num(sources.uses.hot_signal)}
                  {sources.uses.isolated ? `；另有 ${num(sources.uses.isolated)} 个在试运行` : ""}
                </span>
              </p>
              <div className="mt-2.5">
                <HealthBar health={sources.health} />
              </div>
            </section>

            <section>
              <h3 className="mb-2 text-[12.5px] text-ink-3">现在有问题的信源{problems.checked ? ` ${troubled.length} 个` : ""}</h3>
              {!problems.checked ? (
                <p className="text-[13px] text-ink-4">后台检查不是最新的，见上方“需要处理”。</p>
              ) : !troubled.length ? (
                <p className="text-[13px] text-ink-3">没有。</p>
              ) : (
                <ul className="space-y-1.5 text-[13px]">
                  {troubled.slice(0, SHOWN_TROUBLED).map((s) => (
                    <li key={s.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                      <Link to={`/admin/sources/${encodeURIComponent(s.id)}`} className="min-w-0 truncate text-ink-2 hover:text-ink" title={s.name}>
                        {s.name}
                      </Link>
                      {s.problems.map((p) => (
                        <Badge key={p.problem} tone={p.problem === "failing" || p.problem === "unstable" ? "bad" : "muted"}>
                          {p.label}
                        </Badge>
                      ))}
                    </li>
                  ))}
                  {troubled.length > SHOWN_TROUBLED && (
                    <li className="text-[12.5px] text-ink-4">
                      还有 {troubled.length - SHOWN_TROUBLED} 个，见上方“需要处理”或
                      <Link to="/admin/sources?health=failing" className="text-ink-3 underline hover:text-ink">
                        失败的信源
                      </Link>
                    </li>
                  )}
                </ul>
              )}
            </section>

            <section>
              <h3 className="mb-2 flex items-center gap-2 text-[12.5px] text-ink-3">
                自动扩充信源 <Badge tone={MODES[sources.pipeline.mode].tone}>{MODES[sources.pipeline.mode].label}</Badge>
              </h3>
              <p className="text-[13px] leading-relaxed text-ink-3">{MODES[sources.pipeline.mode].text}</p>
              <p className="mt-1.5 text-[13px] leading-relaxed text-ink-2">
                候选：待探测 {num(sources.pipeline.states.pending)}，试运行 {num(sources.pipeline.states.trial)}，已转正 {num(sources.pipeline.states.promoted)}
                ，没通过探测 {num(sources.pipeline.states.parked)}，试运行淘汰 {num(sources.pipeline.states.rejected)}
                {sources.pipeline.promoted_week || sources.pipeline.rejected_week
                  ? `；近 7 天转正 ${num(sources.pipeline.promoted_week)}、淘汰 ${num(sources.pipeline.rejected_week)}`
                  : ""}
              </p>
              {sources.pipeline.parked_reasons.length > 0 && (
                <p className="mt-1 text-[12.5px] leading-relaxed text-ink-4">
                  没通过的原因：
                  {sources.pipeline.parked_reasons
                    .slice(0, 5)
                    .map((r) => `${r.label} ${num(r.count)}`)
                    .join("、")}
                  。没通过的会按原因定时再试。
                </p>
              )}
            </section>
          </div>

          <section className="min-w-0">
            <h3 className="mb-2 text-[12.5px] text-ink-3">按国家</h3>
            {sources.countries.length ? (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[460px] text-[13px]">
                  <caption className="sr-only">每个国家在跑的信源、抓取正常与失败的个数，以及试运行和候选的个数</caption>
                  <thead className="text-left text-[12px] text-ink-4">
                    <tr>
                      <th className="py-1.5 pr-3 font-normal">国家</th>
                      <th className="px-2 py-1.5 text-right font-normal">在跑</th>
                      <th className="px-2 py-1.5 text-right font-normal">抓取正常</th>
                      <th className="px-2 py-1.5 text-right font-normal">连续失败</th>
                      <th className="px-2 py-1.5 text-right font-normal">试运行</th>
                      <th className="px-2 py-1.5 text-right font-normal">待探测</th>
                      <th className="py-1.5 pl-2 text-right font-normal">没通过</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {sources.countries.slice(0, 20).map((c) => (
                      <tr key={c.country ?? "-"}>
                        <td className="py-1.5 pr-3 text-ink-2">{c.name}</td>
                        <td className="num px-2 py-1.5 text-right font-medium text-ink">{num(c.running)}</td>
                        <td className="num px-2 py-1.5 text-right text-ink-2">{num(c.ok)}</td>
                        <td className={`num px-2 py-1.5 text-right ${c.failing ? "font-medium text-hot" : "text-ink-4"}`}>{num(c.failing)}</td>
                        <td className="num px-2 py-1.5 text-right text-ink-2">{num(c.trial)}</td>
                        <td className="num px-2 py-1.5 text-right text-ink-2">{num(c.pending)}</td>
                        <td className="num py-1.5 pl-2 text-right text-ink-4">{num(c.parked)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {sources.countries.length > 20 && <p className="mt-2 text-[12px] text-ink-4">只列前 20 个国家，共 {sources.countries.length} 个。</p>}
              </div>
            ) : (
              <p className="text-[13px] text-ink-3">还没有开着的资讯信源。</p>
            )}
          </section>
        </div>
      )}
    </Card>
  );
}
