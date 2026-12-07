// The home page's opening block (TASK-0907), the old block's markup and words (app/features/region/HomeCountry.tsx,
// TASK-0633, TASK-0636): the newest items of the reader's country, their province's first, above the worldwide picks.
// It is drawn after hydration from the public v3 lists (the feed's lean read and the 7-day map, TASK-0905), so the page
// itself stays one page for everyone: the same HTML for every reader, cache and search engine.
import { useEffect, useRef, useState } from "react";
import { V3Feed } from "@amp/contracts/http/v3";
import { dateFormatFor } from "../../app/lib/format.ts";
import {
  type HomeCountry as Choice,
  HOME_COUNTRIES,
  readHomeProvince,
  resolveHomeCountry,
  WORLD,
  writeHomeCountry,
  writeHomeProvince,
} from "../../app/lib/home-country.ts";
import { apiFetch } from "../../app/lib/http.ts";
import { fill, type Locale, localizedPath } from "../i18n/locale.ts";
import { useHeldItems } from "../shell/ContentGuard.tsx";
import type { Card } from "./card.tsx";
import { useJurisdictionChoices, useRegionName } from "./filters.tsx";
import { countryNewsPath, readMap } from "./map.tsx";
import { IntentLink } from "./ui.tsx";
import type { FeedWords } from "./words.ts";

type Item = Card["item"];
type Local = { code: string; province: string | null; items: Item[]; near: Set<string>; week: number | null; from: string | null };
/** How many of the country's newest items open the page; the feed's lean read returns exactly this many (TASK-0714). */
const ROWS = 5;

async function readFeed(code: string): Promise<Item[]> {
  const response = await apiFetch(`/api/v3/feed?jurisdiction=${encodeURIComponent(code)}&lean=true`, { baseUrl: globalThis.location.origin });
  if (!response.ok) throw new Error("items unavailable");
  return V3Feed.parse(await response.json()).cards.map((card) => card.item);
}

/** The province's newest items first, then the country's to fill the rows; a failed province read only loses its share. */
async function readLocal(code: string, province: string | null): Promise<Local> {
  const [country, own] = await Promise.all([readFeed(code), province ? readFeed(province).catch(() => []) : []]);
  const near = new Set(own.slice(0, ROWS).map((item) => item.id));
  const items = [...own.slice(0, ROWS), ...country.filter((item) => !near.has(item.id))].slice(0, ROWS);
  // The week's count is a nicety: without the map the block still shows the items.
  const map = await readMap("7d").catch(() => null);
  return { code, province, items, near, week: map?.countries.find((c) => c.code === code)?.count ?? null, from: map?.from ?? null };
}

export function HomeCountry({ words, locale }: { words: FeedWords; locale: Locale }) {
  const english = locale === "en";
  const { relativeTime } = dateFormatFor(english);
  const nameOf = useRegionName(locale);
  const { choices } = useJurisdictionChoices();
  // A withdrawal re-mounts this block (ContentGuard); while new arrivals wait, only the items that were on screen come back.
  const scope = useRef(useHeldItems());
  const [choice, setChoice] = useState<Choice | null>(null);
  const [local, setLocal] = useState<Local | "none" | null>(null);
  const [picking, setPicking] = useState(false);
  const to = (path: string) => localizedPath(path, locale);

  useEffect(() => {
    let live = true;
    resolveHomeCountry().then((found) => live && setChoice(found));
    return () => {
      live = false;
    };
  }, []);
  const code = choice?.code ?? null;
  const [province, setProvince] = useState<string | null>(null);
  // The stored province belongs to one country: another country starts without one.
  useEffect(() => setProvince(code ? readHomeProvince(code) : null), [code]);
  useEffect(() => {
    if (!code) return setLocal(null);
    let live = true;
    setLocal(null);
    readLocal(code, province).then(
      (found) => {
        if (!live) return;
        const allowed = scope.current;
        const items = allowed ? found.items.filter((item) => allowed.has(item.id)) : found.items;
        setLocal(items.length ? { ...found, items } : "none");
      },
      () => live && setLocal("none"),
    );
    return () => {
      live = false;
    };
  }, [code, province]);

  // Provinces the country's items are already sorted into; a country without any offers no second choice.
  const provinces = (choices ?? []).filter((place) => place.kind === "subdivision" && place.parent === code && place.news_scope && place.news_count > 0);
  const chooseProvince = (value: string) => {
    writeHomeProvince(value);
    setProvince(value || null);
  };
  const countries = (choices ?? []).filter((place) => HOME_COUNTRIES.includes(place.code) && place.news_scope && place.news_count > 0);
  const choose = (value: string) => {
    writeHomeCountry(value);
    setPicking(false);
    setChoice({ code: value === WORLD ? null : value, chosen: true });
  };
  // Nothing is drawn until the country is known and, for a country, its items are read: no empty frame flashes.
  if (!choice || !choices || (code && local === null)) return null;
  const place = code ? (choices.find((one) => one.code === code) ?? { code, label: code, kind: "country" }) : null;
  const name = place ? nameOf(place) : null;
  const picker = (
    <select
      aria-label={words.pick}
      className="rounded-md border border-line bg-surface px-2 py-1 text-[13px] text-ink"
      value={code ?? WORLD}
      onChange={(event) => choose(event.target.value)}
    >
      <option value={WORLD}>{words.world}</option>
      {code && !countries.some((one) => one.code === code) && <option value={code}>{name}</option>}
      {countries
        .map((one) => ({ code: one.code, name: nameOf(one) }))
        .sort((a, b) => a.name.localeCompare(b.name, english ? "en" : "zh-Hans-CN"))
        .map((one) => (
          <option key={one.code} value={one.code}>
            {one.name}
          </option>
        ))}
    </select>
  );
  const change = picking ? (
    picker
  ) : (
    <button type="button" className="text-[13px] text-ink-3 underline-offset-2 hover:text-accent hover:underline" onClick={() => setPicking(true)}>
      {code ? words.change : words.choose}
    </button>
  );

  if (!code || !name || local === "none" || local === null)
    return (
      <p data-home-country="line" className="mb-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-ink-3">
        <span>{code && name ? fill(words.nothing, { country: name }) : words.worldFirst}</span>
        {change}
      </p>
    );
  return (
    <section data-home-country={code} aria-labelledby="home-country" className="card home-country mb-6 px-4 pb-3 pt-3.5 lg:px-5">
      <div className="mb-1 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id="home-country" className="text-[15px] font-semibold text-ink">
          {fill(words.localTitle, { country: name })}
          {local.week !== null && <span className="ml-2 text-[12.5px] font-normal text-ink-3">{fill(words.localWeek, { count: local.week })}</span>}
        </h2>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          {provinces.length > 0 && (
            <select
              aria-label={words.localProvince}
              className="rounded-md border border-line bg-surface px-2 py-1 text-[13px] text-ink"
              value={provinces.some((one) => one.code === province) ? province! : ""}
              onChange={(event) => chooseProvince(event.target.value)}
            >
              <option value="">{words.anyProvince}</option>
              {provinces
                .map((one) => ({ code: one.code, name: nameOf(one) }))
                .sort((a, b) => a.name.localeCompare(b.name, english ? "en" : "zh-Hans-CN"))
                .map((one) => (
                  <option key={one.code} value={one.code}>
                    {one.name}
                  </option>
                ))}
            </select>
          )}
          {change}
        </div>
      </div>
      <ol className="divide-y divide-line-soft">
        {local.items.map((item) => (
          <li key={item.id} data-item-id={item.id}>
            <IntentLink to={to(`/items/${item.id}`)} className="group flex flex-col gap-0.5 py-2 sm:flex-row sm:items-baseline sm:gap-3">
              <span className="min-w-0 flex-1 text-[14.5px] leading-snug text-ink group-hover:text-accent">
                {local.near.has(item.id) && (
                  <span data-near className="mr-1.5 rounded bg-accent-soft px-1.5 py-0.5 align-[1px] text-[11.5px] font-medium text-accent">
                    {words.near}
                  </span>
                )}
                {(english && item.english?.title) || item.title}
              </span>
              <span className="shrink-0 text-[12px] text-ink-4 sm:whitespace-nowrap">
                {item.publisher_name} · {relativeTime(item.timeline_at)}
              </span>
            </IntentLink>
          </li>
        ))}
      </ol>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[13px]">
        <span className="flex flex-wrap gap-x-4 gap-y-1">
          <IntentLink to={to(`/country/${code}`)} className="font-medium text-accent hover:underline">
            {fill(words.localAll, { country: name })} →
          </IntentLink>
          {local.province && local.near.size > 0 && (
            <IntentLink to={to(countryNewsPath(local.province, local.from ? { from: local.from } : null))} className="font-medium text-accent hover:underline">
              {fill(words.localAll, {
                country: nameOf(provinces.find((one) => one.code === local.province) ?? { code: local.province, label: local.province, kind: "subdivision" }),
              })}{" "}
              →
            </IntentLink>
          )}
        </span>
        {!choice.chosen && <span className="text-[12px] text-ink-4">{words.guessed}</span>}
      </div>
    </section>
  );
}
