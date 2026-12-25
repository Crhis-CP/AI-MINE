// 热点榜, the third reading of the news beside 精选 and 全部: the events most talked about, hottest first.
import { withSubject } from "@amp/industry/site";
import { useLocation } from "react-router";
import { readerPageHeaders } from "../../shared/api.server.ts";
import { dateFormatFor } from "../../shared/format.ts";
import { Badge, HotRow, Lead, Runner } from "../hot/entry.tsx";
import { readRanking } from "../hot/read.server.ts";
import { hotWords } from "../hot/words.ts";
import { localeOf, wordsFor } from "../i18n/locale.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { Opens } from "../parts/opens.tsx";
import { Said } from "../parts/said.tsx";
import { NewsScope } from "../shell/NewsScope.tsx";
import { ListBar, SearchButton } from "../shell/Phone.tsx";
import type { Route } from "./+types/hot";

export async function loader({ request }: Route.LoaderArgs) {
  return { hot: await readRanking(request), base: siteAddress() };
}

/** The HTML may be shared briefly (TASK-0672); its data is read fresh. */
export function headers() {
  return readerPageHeaders();
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  return pageMeta({
    base: loaderData?.base ?? "",
    locale,
    title: hotWords(locale).title,
    description:
      locale === "en"
        ? "The mining events drawing the most coverage over the past three days, up to 50 by heat: heat index, trend and the public sources behind each."
        : `近三天${withSubject("领域")}讨论最多的事件，按热度最多列出 50 件：热度指数、趋势与组成热度的公开来源。`,
    path: "/hot",
    image: "/og/pages/hot.png",
  });
}

const BADGES = ["surge", "new", "rising"] as const;

export default function HotPage({ loaderData: { hot } }: Route.ComponentProps) {
  const locale = localeOf(useLocation().pathname);
  const words = hotWords(locale);
  const [lead, ...rest] = hot.entries;
  const others = rest.slice(2);
  return (
    <div className="pb-6 [--phone-bar-offset:48px] lg:[--phone-bar-offset:0px]">
      <ListBar center={null} actions={<SearchButton locale={locale} words={wordsFor(locale)} />} locale={locale} words={wordsFor(locale)} />
      <NewsScope className="pb-2.5 pt-0.5 lg:hidden" />
      <h1 className="text-[34px] font-bold leading-[41px] text-ink max-lg:sr-only">{words.title}</h1>
      {!lead ? (
        <div className="mt-2 lg:mt-5">
          <Said title={words.empty}>{words.emptyText}</Said>
        </div>
      ) : (
        <>
          <p className="text-[15px] leading-[22px] text-ink-3 lg:mt-2 lg:text-[17px]">{words.most(hot.windowHours, hot.entries.length)}</p>
          <Opens
            name="hot-method"
            label={words.how}
            before={
              hot.computedAt && (
                <span className="num text-[13px] leading-[18px] text-ink-4">{words.updated(dateFormatFor(locale === "en").monthDayTime(hot.computedAt))}</span>
              )
            }
            className="mb-1 lg:mb-3"
          >
            <div className="max-w-[46em] space-y-2.5 pb-4 pt-1 text-[15px] leading-[25px] text-ink-3">
              {words.howText.map((said) => (
                <p key={said}>{said}</p>
              ))}
              <dl className="flex flex-wrap gap-x-5 gap-y-1.5">
                {BADGES.map((kind) => (
                  <div key={kind} className="flex items-center gap-2">
                    <dt>
                      <Badge kind={kind} words={words} />
                    </dt>
                    <dd>{words.badgeMeans[kind]}</dd>
                  </div>
                ))}
              </dl>
            </div>
          </Opens>
          <section aria-label={words.topThree} className="grid gap-3 lg:grid-cols-12 lg:gap-5">
            <div className="lg:col-span-7 lg:row-span-2 xl:col-span-8">
              <Lead entry={lead} words={words} locale={locale} />
            </div>
            {rest.slice(0, 2).map((entry) => (
              <div key={entry.story.publicId} className="lg:col-span-5 xl:col-span-4">
                <Runner entry={entry} words={words} locale={locale} />
              </div>
            ))}
          </section>
          {others.length > 0 && (
            <section aria-label={words.others} className="mt-3 lg:mt-5">
              <ol start={4} className="divide-y divide-line-soft overflow-hidden rounded-panel bg-surface shadow-[var(--shadow-card)]">
                {others.map((entry) => (
                  <HotRow key={entry.story.publicId} entry={entry} words={words} locale={locale} />
                ))}
              </ol>
            </section>
          )}
        </>
      )}
    </div>
  );
}
