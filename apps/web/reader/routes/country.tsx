// One country's news (/country/:code), for the countries the home page can open with: how much of it there is, the
// newest by day, and the country's laws. The country in its heading is the choice of another, which the home page then
// opens with too (lib/home-country.ts).
import { useState } from "react";
import { data, useLocation, useNavigate } from "react-router";
import { V3LawDocuments } from "@amp/contracts/http/laws";
import { V3NewsMap } from "@amp/contracts/http/v3";
import { readerPageHeaders } from "../../shared/api.server.ts";
import { markDegraded } from "../../shared/cache.server.ts";
import { countryWords } from "../country/words.ts";
import { DayList } from "../feed/days.tsx";
import { LawsCard } from "../feed/laws.tsx";
import { askedOf, namedPlace, readFeed } from "../feed/reads.server.ts";
import { feedWords } from "../feed/words.ts";
import { basePath, fill, type Locale, localeOf, localizedPath, wordsFor } from "../i18n/locale.ts";
import { cardWords } from "../item/card-words.ts";
import { type LawsFound, lawsFound } from "../laws/found.ts";
import { readSite } from "../lib/api.server.ts";
import { useAskedPath } from "../lib/asked.ts";
import { held } from "../lib/held.ts";
import { HOME_COUNTRIES, WORLD, writeHomeCountry } from "../lib/home-country.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { v3Shapes } from "../lib/shapes.ts";
import { useStillTrue } from "../lib/still-true.ts";
import { BackButton } from "../parts/back.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Link } from "../parts/link.tsx";
import { Swap } from "../parts/motion.tsx";
import { Said } from "../parts/said.tsx";
import { HeadingSelect } from "../parts/select.tsx";
import { Icon } from "../shell/icons.tsx";
import { ListBar, SearchButton } from "../shell/Phone.tsx";
import type { Route } from "./+types/country";

/** The country's newest laws, and the version of the site's content they were read from. */
type Laws = LawsFound & { version: string };
const lawsOf = (code: string) => `/api/v3/policies/documents?jurisdiction=${code}&page_size=5`;
const toLaws = (answer: V3LawDocuments, locale: Locale): Laws => ({ ...lawsFound(answer, locale), version: answer.content_version });

export async function loader({ params, request }: Route.LoaderArgs) {
  const { code } = params;
  if (!HOME_COUNTRIES.includes(code)) throw new Response("Not found", { status: 404 });
  const locale = localeOf(new URL(request.url).pathname);
  // A count that could not be read is left out, laws that could not be read are said so, and that page is not kept.
  const missing = () => {
    markDegraded();
    return null;
  };
  const countIn = (window: "1d" | "7d") =>
    readSite(request, "/api/v3/news-map", V3NewsMap, { window }).then(({ body }) => body.countries.find((one) => one.code === code)?.count ?? null, missing);
  const [{ feed, quoted }, today, week, laws] = await Promise.all([
    readFeed(request, askedOf(new URLSearchParams({ jurisdiction: code }))),
    countIn("1d"),
    countIn("7d"),
    readSite(request, lawsOf(code), held(V3LawDocuments)).then(({ body }) => toLaws(body, locale), missing),
  ]);
  const places = HOME_COUNTRIES.map((one) => namedPlace(one, locale)!).sort((a, b) => a.name.localeCompare(b.name, locale === "en" ? "en" : "zh-Hans-CN"));
  return data(
    { base: siteAddress(), code, places, cards: feed.cards, todayCount: feed.today_count, quoted, today, week, laws },
    { headers: readerPageHeaders() },
  );
}

/** The HTML may be shared briefly (TASK-0672); its data is read fresh. */
export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  if (!loaderData) return [];
  const { base, code, places } = loaderData;
  const locale = localeOf(location.pathname);
  const words = countryWords(locale),
    country = places.find((one) => one.code === code)!.name;
  return pageMeta({ base, locale, title: fill(words.title, { country }), description: fill(words.description, { country }), path: `/country/${code}` });
}

export default function CountryPage({ loaderData }: Route.ComponentProps) {
  const { code, places, cards, todayCount, quoted, today, week, laws } = loaderData;
  const locale = localeOf(useLocation().pathname);
  const words = countryWords(locale);
  const navigate = useNavigate();
  const to = (path: string) => localizedPath(path, locale);
  // The country that was chosen is named at once; its news may take a moment longer.
  const going = basePath(useAskedPath()).slice("/country/".length);
  const chosen = places.find((one) => one.code === going)?.code ?? code;
  const nameOf = (country: string) => places.find((one) => one.code === country)!.name;
  const country = nameOf(code);
  const [before, after] = fill(words.title, { country: "|" }).split("|");
  const counts = [today !== null && fill(words.today, { count: today }), week !== null && fill(words.week, { count: week })].filter(Boolean);
  return (
    <div className="pb-6 [--phone-bar-offset:48px] lg:[--phone-bar-offset:0px]">
      <ListBar
        leading={<BackButton to="/" />}
        center={null}
        actions={<SearchButton locale={locale} words={wordsFor(locale)} />}
        locale={locale}
        words={wordsFor(locale)}
      />
      <div className="hidden lg:block">
        <BackButton to="/" />
      </div>
      <header className="pb-4 pt-3 lg:pt-1">
        <HeadingSelect
          label={words.choose}
          value={chosen}
          onChange={({ currentTarget: { value } }) => {
            writeHomeCountry(value);
            void navigate(to(value === WORLD ? "/" : `/country/${value}`));
          }}
          options={
            <>
              <option value={WORLD}>{words.world}</option>
              {places.map((one) => (
                <option key={one.code} value={one.code}>
                  {one.name}
                </option>
              ))}
            </>
          }
          className="w-fit"
        >
          <h1 data-page-title="" className="text-[34px] font-bold leading-[41px] text-ink">
            {before}
            <Swap id={chosen}>{nameOf(chosen)}</Swap>
            <Icon name="chevronDown" size={20} className="inline-block align-[-2px] text-ink-4 noscript:hidden" />
            {after}
          </h1>
        </HeadingSelect>
        {counts.length > 0 && (
          <p data-waiting={chosen !== code} className="waiting num mt-1 text-[15px] leading-[22px] text-ink-3">
            {counts.join(" · ")}
          </p>
        )}
      </header>
      <div data-waiting={chosen !== code} className="waiting">
        {cards.length ? (
          <DayList
            key={code}
            cards={cards}
            quoted={quoted}
            filters={{ jurisdiction: code }}
            todayCount={todayCount}
            words={feedWords(locale)}
            itemWords={cardWords(locale)}
            locale={locale}
          />
        ) : (
          <Said
            title={fill(words.empty, { country })}
            action={
              <Link to={to("/")} className={TEXT_BUTTON}>
                {words.toWorld}
              </Link>
            }
          >
            {null}
          </Said>
        )}
        <Link to={to(`/all?jurisdiction=${code}`)} className={`${TEXT_BUTTON} mt-2`}>
          {fill(words.more, { country })} <Icon name="chevronRight" size={16} />
        </Link>
        <CountryLaws key={code} code={code} read={laws} locale={locale} />
      </div>
    </div>
  );
}

/** They change by themselves while the page is open; the news over them waits to be asked for (shell/ContentGuard.tsx). */
function CountryLaws({ code, read, locale }: { code: string; read: Laws | null; locale: Locale }) {
  const [newer, setNewer] = useState<{ than: Laws | null; laws: Laws } | null>(null);
  const laws = newer?.than === read ? newer.laws : read;
  useStillTrue(lawsOf(code), laws?.version ?? null, async (answer) => {
    const [shapes, { lawsFound }] = await Promise.all([v3Shapes(), import("../laws/found.ts")]);
    const now = held(shapes.V3LawDocuments).parse(answer);
    setNewer({ than: read, laws: { ...lawsFound(now, locale), version: now.content_version } });
  });
  if (laws?.total === 0) return null;
  return <LawsCard laws={laws} all={`/policies/all?jurisdiction=${code}`} locale={locale} />;
}
