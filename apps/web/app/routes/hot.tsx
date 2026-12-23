import { NewsScope } from "../components/shell/NewsScope";
import { PhoneBar } from "../components/shell/PhoneBar";
import { useTr, useDateFormat } from "../i18n";
import { scrollBehavior } from "../lib/motion";
import { withSubject } from "@amp/industry/site";
import { useLoaderData } from "react-router";
import { IntentLink as Link } from "../components/ui/IntentLink";
import type { HotEntryView, HotResponse } from "@amp/contracts/site";
import { loadOr404, readerPageHeaders } from "../lib/api.server";
import { pageMeta } from "../lib/seo";
import { shortSourceName } from "../lib/format";
import { Badge } from "../components/ui/Badge.tsx";
import { EmptyState } from "../components/ui/Page";
import { IconChevronDown, IconInfo } from "../components/icons";
import { Sparkline } from "../features/hot/Sparkline";
import { Delta } from "../features/hot/Delta";

export async function loader({ request }: { request: Request }) {
  return { hot: await loadOr404<HotResponse>("/api/site/hot", { signal: request.signal }) };
}

export function meta() {
  return pageMeta({
    title: withSubject("热点榜"),
    description: `近三天${withSubject("领域")}讨论最多的事件，按热度最多列出 50 件：热度指数、趋势与组成热度的公开来源。`,
    descriptionEn:
      "The mining events drawing the most coverage over the past three days, up to 50 by heat: heat index, trend and the public sources behind each.",
    path: "/hot",
    image: "/og/pages/hot.png",
  });
}

/** The HTML may be shared briefly (TASK-0672); its data is read fresh. */
export function headers() {
  return readerPageHeaders();
}

const BADGES: Record<HotEntryView["badges"][number], { label: string; tone: "hot" | "accent" | "amber"; hint: string }> = {
  surge: { label: "爆", tone: "hot", hint: "讨论快速增加" },
  new: { label: "新", tone: "accent", hint: "首报 6 小时内" },
  rising: { label: "发酵中", tone: "amber", hint: "讨论仍在增加" },
};

const RANK_COLOR = ["text-rank-1", "text-rank-2", "text-rank-3"];
const rankColor = (rank: number) => RANK_COLOR[rank - 1] ?? "text-rank-rest";
const pad = (rank: number) => String(rank).padStart(2, "0");

/** "两家来源名称等 4 个来源 · 7 个独立参与方". */
function Voices({ e }: { e: HotEntryView }) {
  const tr = useTr();
  const names = e.sourceNames.slice(0, 2).map(shortSourceName);
  const inAll =
    e.sourceCount > names.length
      ? tr(" 等 {sourceCount} 个来源", { sourceCount: e.sourceCount })
      : names.length
        ? tr(" 报道")
        : tr("{sourceCount} 个来源", { sourceCount: e.sourceCount });
  return (
    <span className="min-w-0 text-[13.5px] leading-snug text-ink-4">
      {/* Names wrap where they must, two of them can be wider than a phone; the counts stay whole, and may start a line. */}
      {names.length > 0 && <span className="text-ink-3">{names.join(tr("、"))}</span>} <span className="whitespace-nowrap">{inAll.trim()}</span>
      <span className="mx-1.5 text-line-strong">·</span>{" "}
      <span className="whitespace-nowrap">
        <span className="num">{e.participantCount}</span> {tr("个独立参与方")}
      </span>
    </span>
  );
}

function Badges({ e }: { e: HotEntryView }) {
  const tr = useTr();
  return e.badges.map((b) => (
    <Badge key={b} tone={BADGES[b].tone} title={tr.maybe(BADGES[b].hint)}>
      {tr.maybe(BADGES[b].label)}
    </Badge>
  ));
}

/** The whole card opens the event; the title carries the link and stretches over the card. */
function StoryLink({ e, className }: { e: HotEntryView; className: string }) {
  return (
    <Link to={`/story/${e.story.publicId}`} className={`transition-colors after:absolute after:inset-0 after:content-[''] ${className}`}>
      {e.story.title}
    </Link>
  );
}

/**
 * The lead card's side panel: the story's day of heat, drawn large on a faint wash, with where it
 * peaked. Without enough comparable hours the text takes the width.
 */
function HeatPanel({ e }: { e: HotEntryView }) {
  const tr = useTr();
  const seen = e.spark.filter((v): v is number => v !== null);
  const peak = Math.max(...seen);
  const peakAt = e.spark.findIndex((v) => v === peak);
  return (
    <div className="order-first flex aspect-[2/1] flex-col rounded-panel bg-accent-softer p-4 ring-1 ring-inset ring-line-soft xl:order-none xl:aspect-[16/10] dark:bg-accent-soft">
      <div className="flex items-baseline justify-between text-[12.5px] text-ink-4">
        <span className="font-semibold text-ink-3">{tr("24 小时热度")}</span>
        <span>
          {tr("峰值")} <span className="mono text-ink-2">{Math.round(peak)}</span>
          {peakAt >= 0 && <span> · {peakAt === e.spark.length - 1 ? tr("当前") : tr("{peakAt} 小时前", { peakAt: e.spark.length - 1 - peakAt })}</span>}
        </span>
      </div>
      <Sparkline values={e.spark} area stretch className="mt-2 min-h-0 w-full flex-1 text-accent" />
      <div className="mt-2 flex justify-between text-[12px] text-ink-4">
        <span>{tr("24 小时前")}</span>
        <span>{tr("现在")}</span>
      </div>
    </div>
  );
}

/** No. 1: the event people are talking about most, with its digest, latest turn and day of heat. */
function Lead({ e }: { e: HotEntryView }) {
  const tr = useTr();
  const panel = e.spark.filter((v) => v !== null).length >= 3;
  return (
    <article className="card card-hover group relative flex flex-col overflow-hidden p-5 sm:p-6">
      <div className="flex items-center gap-2.5">
        <span className={`mono text-[13px] font-bold tracking-[0.16em] ${rankColor(e.rank)}`}>NO.{pad(e.rank)}</span>
        <Badges e={e} />
        <Delta trend={e.trend} pct={e.trendPct} className="ml-auto" />
      </div>
      <div className={`mt-4 grid gap-5 ${panel ? "xl:grid-cols-[minmax(0,1fr)_minmax(0,0.72fr)] xl:gap-7" : ""}`}>
        <div className="min-w-0">
          <h2 className="text-[21px] font-bold leading-[1.4] tracking-[-0.01em] text-ink sm:text-[23px] lg:text-[25px] lg:leading-[1.38]">
            <StoryLink e={e} className="group-hover:text-accent" />
          </h2>
          {e.summary && <p className="mt-3 line-clamp-3 text-[15px] leading-[1.75] text-ink-3">{e.summary}</p>}
        </div>
        {panel && <HeatPanel e={e} />}
      </div>
      {/* Side by side while the card is wide enough; on a narrow card the day of heat and the index
          move under the voices, to the right, instead of squeezing them into a column. */}
      <div className="mt-auto flex flex-wrap items-end gap-x-6 gap-y-4 pt-5">
        <div className="min-w-0 flex-[1_1_18rem] space-y-2.5">
          {e.latest && (
            <p className="line-clamp-2 text-[14px] leading-[1.7] text-ink-2">
              <span className="mr-2 text-[13px] font-semibold text-accent">{tr("最新进展")}</span>
              {e.latest}
            </p>
          )}
          <div className="flex items-center gap-3">
            <Voices e={e} />
          </div>
        </div>
        <div className="flex w-full shrink-0 items-end justify-between gap-5 sm:ml-auto sm:w-auto sm:justify-end">
          {!panel && <Sparkline values={e.spark} area className="h-10 w-[140px] text-accent" />}
          <div className="ml-auto text-right">
            <div className="mono text-[34px] font-semibold leading-none tracking-[-0.03em] text-ink">{Math.round(e.heat)}</div>
            <div className="mt-1 text-[12.5px] text-ink-4">{tr("热度指数")}</div>
          </div>
        </div>
      </div>
    </article>
  );
}

/** No. 2 and 3: the same card, smaller, without the side panel. */
function Runner({ e }: { e: HotEntryView }) {
  const tr = useTr();
  return (
    <article className="card card-hover group relative flex flex-col px-5 py-4">
      <div className="flex items-center gap-2.5">
        <span className={`mono text-[13px] font-bold tracking-[0.16em] ${rankColor(e.rank)}`}>NO.{pad(e.rank)}</span>
        <Badges e={e} />
        <Delta trend={e.trend} pct={e.trendPct} className="ml-auto" />
      </div>
      <h2 className="mt-2.5 line-clamp-2 text-[16px] font-[650] leading-[1.5] text-ink">
        <StoryLink e={e} className="group-hover:text-accent" />
      </h2>
      {e.summary && <p className="mt-1.5 line-clamp-2 text-[14px] leading-[1.7] text-ink-3 lg:line-clamp-1">{e.summary}</p>}
      {/* The day of heat goes under the counts where the two do not fit side by side: a narrow phone, in English. */}
      <div className="mt-auto flex flex-wrap items-end gap-x-4 gap-y-2 pt-3">
        <div className="flex min-w-min flex-1 flex-col gap-1.5">
          <span className="text-[13px] text-ink-4">
            <span className="whitespace-nowrap">
              <span className="num">{e.sourceCount}</span> {tr("个来源")}
            </span>{" "}
            ·{" "}
            <span className="whitespace-nowrap">
              <span className="num">{e.participantCount}</span> {tr("个独立参与方")}
            </span>
          </span>
        </div>
        <div className="ml-auto flex items-end gap-3">
          <Sparkline values={e.spark} className="h-7 w-[92px] text-accent" />
          <span className="mono text-[24px] font-semibold leading-none tracking-[-0.02em] text-ink">{Math.round(e.heat)}</span>
        </div>
      </div>
    </article>
  );
}

/** No. 4–10: a row each, with a line of the digest, the source count, the day of heat and the index. */
function Row({ e }: { e: HotEntryView }) {
  const tr = useTr();
  return (
    <li className="group relative grid grid-cols-[30px_minmax(0,1fr)] items-start gap-x-3 px-4 py-3 transition-colors hover:bg-bg-sunk/70 sm:px-5 lg:grid-cols-[44px_minmax(0,1fr)_auto_104px_76px] lg:items-center lg:gap-x-6 lg:px-6 lg:py-3.5 dark:hover:bg-bg-muted/40">
      <span
        className={`mono text-[16px] font-semibold leading-[24px] lg:text-[17px] ${rankColor(e.rank)}`}
        aria-label={tr("热度排名第 {rank} 位", { rank: e.rank })}
      >
        {pad(e.rank)}
      </span>
      <div className="min-w-0">
        <h3 className="text-[16px] font-[650] leading-[1.55] text-ink">
          <StoryLink e={e} className="group-hover:text-accent" />
          {e.badges.length > 0 && (
            <span className="ml-2 inline-flex translate-y-[-2px] gap-1 align-middle">
              <Badges e={e} />
            </span>
          )}
        </h3>
        {e.summary && <p className="mt-0.5 line-clamp-2 text-[14px] leading-[1.65] text-ink-4 lg:line-clamp-1">{e.summary}</p>}
        <div className="mt-2 flex items-center gap-2.5 lg:hidden">
          <span className="text-[13px] text-ink-4">
            <span className="num">{e.sourceCount}</span> {tr("个来源")}
          </span>
          <span className="ml-auto flex items-center gap-2">
            <span className="mono text-[17px] font-semibold leading-none text-ink">{Math.round(e.heat)}</span>
            <Delta trend={e.trend} pct={e.trendPct} />
          </span>
        </div>
      </div>
      <div className="hidden items-center gap-2.5 lg:flex">
        <span className="whitespace-nowrap text-[13px] text-ink-4">
          <span className="num">{e.sourceCount}</span> {tr("个来源")}
        </span>
      </div>
      <Sparkline values={e.spark} className="hidden h-7 w-[104px] text-accent lg:block" />
      <div className="hidden flex-col items-end gap-1 lg:flex">
        <span className="mono text-[20px] font-semibold leading-none tracking-[-0.02em] text-ink">{Math.round(e.heat)}</span>
        <Delta trend={e.trend} pct={e.trendPct} />
      </div>
    </li>
  );
}

export default function HotPage() {
  const df = useDateFormat();
  const tr = useTr();
  const { hot } = useLoaderData<typeof loader>();
  const [lead, ...rest] = hot.entries;
  const runners = rest.slice(0, 2);
  const others = rest.slice(2);
  return (
    <div className="pb-10">
      <PhoneBar
        title={tr("热点")}
        large
        sub={
          <>
            {tr("过去{hours}小时 · {count}个热点", { hours: hot.windowHours, count: hot.entries.length })}
            {hot.computedAt && <> · {tr("{time} 更新", { time: df.monthDayTime(hot.computedAt) })}</>}
          </>
        }
        actions={
          <button
            type="button"
            onClick={() => {
              const method = document.getElementById("hot-method") as HTMLDetailsElement | null;
              if (method) {
                method.open = true;
                method.scrollIntoView({ behavior: scrollBehavior(), block: "center" });
              }
            }}
            className="flex h-11 items-center gap-1 px-3 text-[15px] text-accent"
          >
            <IconInfo size={17} />
            {tr("怎么算")}
          </button>
        }
      />
      {/* 资讯's switch on phones (desktops have it from the layout, TASK-0946). */}
      <NewsScope className="pb-2.5 pt-0.5 lg:hidden" />
      <header className="hidden flex-wrap items-end justify-between gap-x-6 gap-y-2 pb-5 pt-1 lg:flex">
        <div>
          <div className="flex items-center gap-2 text-[13px] font-semibold tracking-[0.08em] text-hot">
            <span className="relative flex size-2" aria-hidden="true">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-hot opacity-30" />
              <span className="relative inline-flex size-2 rounded-full bg-hot" />
            </span>
            {tr("实时热度")}
          </div>
          <h1 className="mt-1.5 text-[24px] font-bold leading-[1.3] tracking-[-0.01em] text-ink lg:text-[26px]">{tr.subject("热点榜")}</h1>
          <p className="mt-1.5 text-[14.5px] text-ink-3">
            {tr("过去 {hours} 小时，{subject}讨论最多的 {count} 件事", {
              hours: hot.windowHours,
              subject: tr.subject("领域"),
              count: hot.entries.length || 10,
            })}
          </p>
        </div>
        {hot.computedAt && (
          <p className="text-[13px] text-ink-4">
            <span className="num">{df.monthDayTime(hot.computedAt)}</span> {tr("更新 · 按讨论热度排序")}
          </p>
        )}
      </header>

      {!lead ? (
        <div className="card rounded-sheet">
          <EmptyState title={tr("暂时没有热点")}>{tr("还没有足够多来源共同讨论的事件。")}</EmptyState>
        </div>
      ) : (
        <>
          <section aria-label={tr("热度前三")} className="grid gap-3 lg:grid-cols-12 lg:gap-4">
            <div className="grid lg:col-span-7 lg:row-span-2 xl:col-span-8">
              <Lead e={lead} />
            </div>
            {runners.map((e) => (
              <div key={e.story.publicId} className="grid lg:col-span-5 xl:col-span-4">
                <Runner e={e} />
              </div>
            ))}
          </section>

          {others.length > 0 && (
            <section aria-label={tr("其余热点")} className="mt-6 lg:mt-7">
              <div className="mb-3 flex items-baseline justify-between px-1">
                <h2 className="text-[16px] font-semibold text-ink">
                  {tr("继续看")}{" "}
                  <span className="num font-normal text-ink-4">
                    No.{pad(others[0]!.rank)}–{pad(others[others.length - 1]!.rank)}
                  </span>
                </h2>
                <span className="hidden text-[13px] text-ink-4 lg:block">{tr("来源 · 24 小时走势 · 热度指数")}</span>
              </div>
              <ol className="card divide-y divide-line-soft overflow-hidden">
                {others.map((e) => (
                  <Row key={e.story.publicId} e={e} />
                ))}
              </ol>
            </section>
          )}
        </>
      )}

      <details id="hot-method" className="disclosure group/method mt-8 text-[13px] text-ink-4">
        <summary className="flex items-center gap-1.5 py-1 transition-colors hover:text-ink-2">
          <IconInfo size={15} />
          {tr("热度是怎么算的？")}
          <span className="ml-auto inline-flex items-center gap-0.5">
            <span className="group-open/method:hidden">{tr("了解榜单")}</span>
            <span className="hidden group-open/method:inline">{tr("收起")}</span>
            <IconChevronDown size={13} className="transition-transform duration-200 group-open/method:rotate-180" />
          </span>
        </summary>
        <div className="max-w-[760px] space-y-2 pb-2 pl-[21px] pt-2 leading-[1.75] text-ink-3">
          <p>
            {tr(
              "热度来自参与同一事件的独立账号与机构，重复采集只算一次，并按 24 小时半衰期衰减；只写日期的来源从我们第一次看到它时算起。它衡量讨论活跃程度，不是报道质量评分。",
            )}
          </p>
          <p>
            {tr(
              "榜单每天统计过去 72 小时。至少两家独立来源报道才上榜，按热度最多列出 50 件，不够也不凑数。趋势和 6 小时前比，先扣除时间带来的自然衰减：有新的来源加入才算升温，没有新报道算持平，一天没有新报道算降温。趋势只比较持续覆盖的同一组信源；它反映我们的监测范围，不代表全网人数。缺少可比历史时，不展示趋势线。",
            )}
          </p>
          <p>
            {tr(
              "信源名单只展示可公开阅读的报道来源；讨论参与者还包括只计入热度的账号与机构。同一机构的多个渠道可能合并计数，新闻稿转发平台和发稿方本身算一家，因此参与者不一定多于信源数。点击事件可查看各方报道与观点。",
            )}
          </p>
          <dl className="flex flex-wrap gap-x-5 gap-y-1.5 pt-1">
            {Object.values(BADGES).map((b) => (
              <div key={b.label} className="flex items-center gap-1.5">
                <dt>
                  <Badge tone={b.tone}>{tr.maybe(b.label)}</Badge>
                </dt>
                <dd>{tr.maybe(b.hint)}</dd>
              </div>
            ))}
          </dl>
        </div>
      </details>
    </div>
  );
}
