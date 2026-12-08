// 运维总览 · 模型花费 (TASK-1000): what DeepSeek charged each day by its own balance, next to what we recorded for every
// call (tokens × price), with the calls, tokens and cache hits, so the Owner sees the same day figures as on the provider's
// platform and whether our record agrees. DeepSeek offers a balance API but no usage API, so the day charge is measured.
import type { z } from "zod";
import type { schemas as privateSchemas } from "@amp/contracts/http/private";
import { Badge, Card, Empty } from "@amp/web/admin-ui";
import { num } from "@amp/web/admin-format";
import { agrees, hitRate, spendSummary } from "./overview-spend-read.ts";

type Overview = z.infer<typeof privateSchemas.OpsOverview>;
type Provider = NonNullable<Overview["model_spend"]>[number];

const yuan = (n: number) => `¥${num(n, 2)}`;
const percent = (n: number | null) => (n === null ? "—" : `${Math.round(n * 100)}%`);
/** Tokens in 万 (ten thousand), the unit the provider's own usage page reads easiest in Chinese. */
const wan = (n: number) => (n >= 10_000 ? `${num(Math.round(n / 1000) / 10, 1)} 万` : num(n));
const monthDay = (day: string) => `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;

function Figure({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div>
      <p className="text-[12.5px] text-ink-3">{label}</p>
      <p className="num mt-0.5 text-[20px] font-semibold text-ink">{value}</p>
      <p className="mt-0.5 text-[12.5px] leading-snug text-ink-4">{hint}</p>
    </div>
  );
}

function ProviderSpend({ p, today }: { p: Provider; today: string }) {
  const s = spendSummary(p.days, today);
  const rows = [...p.days].reverse();
  return (
    <div className="space-y-5">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <Figure
          label="今天已扣（截至现在）"
          value={s.today?.platform ? yuan(s.today.platform.spent) : "—"}
          hint={s.today ? `我们记的 ${yuan(s.today.ledger.spent)}，调用 ${num(s.today.ledger.calls)} 次` : "今天还没有数字"}
        />
        <Figure
          label="近 7 天扣款"
          value={s.week.platform === null ? "—" : `${s.week.complete ? "" : "约 "}${yuan(s.week.platform)}`}
          hint={`我们记的 ${yuan(s.week.ledger)}；日均 ${yuan((s.week.platform ?? s.week.ledger) / 7)}`}
        />
        <Figure label="近 7 天调用" value={num(s.week.calls)} hint="每次模型请求算一次，含失败重试" />
        <Figure label="近 7 天缓存命中" value={percent(s.week.hit_rate)} hint="输入里从 DeepSeek 缓存读的比例，命中部分价格低很多" />
      </div>

      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-[13px]">
          <caption className="sr-only">最近每天 DeepSeek 按余额变化算的扣款、我们按用量记的花费、调用次数、输入与缓存命中、输出和充值</caption>
          <thead className="text-left text-[12px] text-ink-4">
            <tr>
              <th className="py-1.5 pr-3 font-normal">日期</th>
              <th className="px-2 py-1.5 text-right font-normal">平台扣款</th>
              <th className="px-2 py-1.5 text-right font-normal">我们记的</th>
              <th className="px-2 py-1.5 text-right font-normal">调用</th>
              <th className="px-2 py-1.5 text-right font-normal">输入（命中率）</th>
              <th className="px-2 py-1.5 text-right font-normal">输出</th>
              <th className="py-1.5 pl-2 text-right font-normal">充值</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {rows.map((d) => {
              const ok = agrees(d);
              const input = d.ledger.cache_hit_tokens + d.ledger.cache_miss_tokens;
              return (
                <tr key={d.day}>
                  <td className="num whitespace-nowrap py-1.5 pr-3 text-ink-2">
                    {monthDay(d.day)}
                    {d.day === today ? <span className="ml-1 text-[12px] text-ink-4">今天</span> : null}
                  </td>
                  <td
                    className="num px-2 py-1.5 text-right text-ink"
                    title={d.platform && !d.platform.complete ? "这天有读数缺口或还没过完，是下限" : undefined}
                  >
                    {d.platform ? `${d.platform.complete ? "" : "≥ "}${yuan(d.platform.spent)}` : "—"}
                  </td>
                  <td className="num px-2 py-1.5 text-right text-ink-2">
                    {yuan(d.ledger.spent)}
                    {ok === false ? (
                      <span className="ml-1.5">
                        <Badge tone="warn">对不上</Badge>
                      </span>
                    ) : null}
                  </td>
                  <td className="num px-2 py-1.5 text-right text-ink-2">{num(d.ledger.calls)}</td>
                  <td className="num px-2 py-1.5 text-right text-ink-2">
                    {wan(input)}
                    <span className="ml-1 text-ink-4">（{percent(hitRate([d]))}）</span>
                  </td>
                  <td className="num px-2 py-1.5 text-right text-ink-2">{wan(d.ledger.output_tokens)}</td>
                  <td className="num py-1.5 pl-2 text-right text-ink-4">{d.platform?.topped_up ? yuan(d.platform.topped_up) : ""}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-[12.5px] leading-relaxed text-ink-4">
        “平台扣款”按 DeepSeek 余额每 30 分钟的变化算：余额少了就是扣款，多了就是充值，和开放平台“用量信息”里每天的消费金额是同一笔钱（DeepSeek
        只提供余额接口，没有按天查花费的接口）。“我们记的”是按每次调用的 token 数乘登记价格算的。两边差超过 5% 且超过 ¥0.30
        时标“对不上”，多半是价格登记过期或有调用没记上。带“≥”的那天读数有缺口或还没过完。
      </p>
    </div>
  );
}

export function SpendCard({ spend, today }: { spend: Overview["model_spend"]; today: string }) {
  return (
    <Card title="模型花费" className="mt-5">
      {spend === null ? (
        <Empty title="暂时读不到">花费数字这次没读出来，一分钟后自动再试。</Empty>
      ) : !spend.length ? (
        <Empty title="还没有余额读数">后台任务每 30 分钟读一次 DeepSeek 余额，读过两次后这里开始按天算扣款。</Empty>
      ) : (
        <div className="space-y-8">
          {spend.map((p) => (
            <section key={p.service}>
              {spend.length > 1 && <h3 className="mb-3 text-[13.5px] font-medium text-ink-2">{p.name}</h3>}
              <ProviderSpend p={p} today={today} />
            </section>
          ))}
        </div>
      )}
    </Card>
  );
}
