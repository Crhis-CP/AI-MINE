// The rewritten topic directory (TASK-0945), after docs/DESIGN.md: each kind of topic in the
// form that suits it. Countries are a ranking, so they are ranked bars; metals are a small fixed set people know by
// symbol, so they are element tiles whose tint says how busy each is; companies (and verified projects) are names to
// look up, so they are a plain name list with their marks. Everything is on one page with a find box over all of it,
// where the old page (app/routes/topics.tsx) showed one group at a time behind a switch. Every topic the old page
// lists is here with the same count and the same way on; its `?g=` addresses lead to their group's section.
import { type CSSProperties, type FormEvent, useEffect, useRef, useState } from "react";
import { data, type ShouldRevalidateFunctionArgs, useLocation, useNavigate, useNavigationType, useSearchParams } from "react-router";
import { schemas as publicSchemas } from "@amp/contracts/http/public";
import { readerPageHeaders } from "../../app/lib/api.server.ts";
import { markDegraded } from "../../app/lib/cache.server.ts";
import { fill, type Locale, localeOf, localizedPath } from "../i18n/locale.ts";
import { readSite } from "../lib/api.server.ts";
import { pageMeta, siteAddress } from "../lib/meta.ts";
import { goToPart } from "../lib/scroll.ts";
import { Link } from "../parts/link.tsx";
import { Swap, usePresence } from "../parts/motion.tsx";
import { ACTION } from "../parts/phone-actions.tsx";
import { Retry } from "../parts/retry.tsx";
import { Icon } from "../shell/icons.tsx";
import { useRetrying } from "../shell/Offline.tsx";
import {
  ANCHORS,
  arrange,
  barWidth,
  count,
  GROUPS,
  type Group,
  groupOf,
  halves,
  initial,
  matches,
  nameWidth,
  needle,
  SYMBOLS,
  type Topic,
  tint,
} from "../topics/directory.ts";
import { topicLabel } from "../topics/names.ts";
import { type TopicsWords, topicsWords } from "../topics/words.ts";
import type { Route } from "./+types/topics";

export async function loader({ request }: Route.LoaderArgs) {
  const locale = localeOf(new URL(request.url).pathname);
  // A failed read is said on the page, with a way to try again, instead of replacing the page with an error.
  const topics = await readSite(request, "/api/site/topics", publicSchemas.TopicDirectory).then(
    ({ body }): Topic[] => body.topics.map((topic) => ({ ...topic, label: topicLabel(topic, locale) })),
    (error: unknown) => {
      if (request.signal.aborted) throw error;
      markDegraded();
      return null;
    },
  );
  return data({ topics, base: siteAddress() }, { headers: readerPageHeaders() });
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

/** The find box's text is in the address and filters what is already here: nothing is read again for it. */
export function shouldRevalidate({ currentUrl, nextUrl, defaultShouldRevalidate }: ShouldRevalidateFunctionArgs) {
  return currentUrl.pathname === nextUrl.pathname && currentUrl.search !== nextUrl.search ? false : defaultShouldRevalidate;
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  const locale = localeOf(location.pathname);
  const words = topicsWords(locale);
  return pageMeta({
    base: loaderData?.base ?? siteAddress(),
    locale,
    title: words.title,
    description: words.description,
    path: "/topics",
    image: "/og/pages/topics.png",
  });
}

type RowProps = { topic: Topic; locale: Locale; words: TopicsWords };

function linkOf({ topic, locale, words }: RowProps) {
  return {
    to: localizedPath(`/topics/${topic.slug}`, locale),
    "aria-label": fill(words.open[topic.basis], { name: topic.label, count: count(topic.recent) }),
    title: locale === "zh" ? topic.definition : undefined,
    "data-topic": topic.slug,
    "data-recent": topic.recent,
  };
}

/** It rolls when the page is read again and there is more. */
const Count = ({ topic }: { topic: Topic }) => (
  <Swap id={topic.recent} roll>
    {count(topic.recent)}
  </Swap>
);

/** A row's light reaches past its words on both sides; on a phone, to the edges of its card. */
const LIT = "press-row -mx-4 flex min-h-[52px] items-center gap-3 px-4 hover:bg-accent-softer lg:-mx-3 lg:rounded-tile lg:px-3";

/**
 * A country: its place, its name, a bar in proportion to the busiest country, and the count. The bars grow as the page
 * is met (`fresh`); one that a search has left out and brought back simply stands there.
 */
function Country({ rank, most, fresh, ...row }: RowProps & { rank: number; most: number; fresh: boolean }) {
  const { topic } = row;
  return (
    <li className="border-t border-line-soft first:border-t-0">
      <Link {...linkOf(row)} data-rank={rank} className={`${LIT} lg:gap-3.5`}>
        <span aria-hidden="true" className="w-[22px] flex-none text-[15px] leading-[20px] text-ink-3 tabular-nums">
          {rank}
        </span>
        <span className="w-[var(--name)] max-w-[42%] flex-none truncate text-[17px] font-semibold leading-[22px] text-ink">{topic.label}</span>
        <span aria-hidden="true" className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-bg-sunk">
          <span
            data-bar=""
            className={`${fresh ? "bar-grow" : ""} block h-full rounded-full ${rank <= 3 ? "bg-[linear-gradient(90deg,var(--accent),var(--gold))]" : "bg-[var(--gold)] opacity-55"}`}
            style={{ width: `${barWidth(topic.recent, most)}%`, animationDelay: `${Math.min(rank - 1, 20) * 15}ms` }}
          />
        </span>
        <span aria-hidden="true" className="w-[var(--count)] flex-none text-right text-[17px] font-semibold leading-[22px] text-ink tabular-nums">
          <Count topic={topic} />
        </span>
      </Link>
    </li>
  );
}

/** A metal: its symbol, its name and the count on a tile tinted by how busy it is. */
function Metal({ most, ...row }: RowProps & { most: number }) {
  const { topic } = row;
  const shade = `color-mix(in srgb, var(--gold) ${(tint(topic.recent, most) * 100).toFixed(1)}%, transparent)`;
  return (
    <li>
      <Link
        {...linkOf(row)}
        className="card press hover:shadow-[var(--shadow-card-hover)] flex h-full flex-col gap-0.5 p-3 lg:p-4"
        style={{ backgroundImage: `linear-gradient(${shade}, ${shade})` }}
      >
        <span aria-hidden="true" className="mb-2 text-[22px] font-bold leading-[28px] text-accent lg:mb-2.5">
          {SYMBOLS[topic.slug] ?? initial(topic.label)}
        </span>
        <span aria-hidden="true" className="truncate text-[17px] font-semibold leading-[22px] text-ink">
          {topic.label}
        </span>
        <span aria-hidden="true" className="text-[15px] leading-[20px] text-ink-2 tabular-nums">
          <Count topic={topic} />
        </span>
      </Link>
    </li>
  );
}

/** A company or a project: its mark (its own artwork, or a letter), its name and the count. */
function Name(row: RowProps) {
  const { topic } = row;
  const src = topic.brand?.src ?? null;
  // The directory's letter belongs to the Chinese name; an English name gets its own first letter.
  const letter = topic.label === topic.name ? topic.brand?.monogram || initial(topic.name) : initial(topic.label);
  return (
    <li className="border-t border-line-soft">
      <Link {...linkOf(row)} className={LIT}>
        <span
          aria-hidden="true"
          className={`grid size-8 flex-none place-items-center overflow-hidden rounded-full text-[15px] font-semibold leading-none text-accent ${src ? "bg-white" : "bg-bg"}`}
        >
          {src ? <img src={src} alt="" loading="lazy" decoding="async" className="size-[64%] object-contain" /> : letter}
        </span>
        <span aria-hidden="true" className="min-w-0 flex-1 truncate text-[17px] leading-[22px] text-ink">
          {topic.label}
        </span>
        <span aria-hidden="true" className="flex-none text-[15px] leading-[20px] text-ink-2 tabular-nums">
          <Count topic={topic} />
        </span>
      </Link>
    </li>
  );
}

function Section({
  group,
  rows,
  all,
  lead,
  fresh,
  locale,
  words,
}: {
  group: Group;
  rows: Topic[];
  all: Topic[];
  lead: boolean;
  fresh: boolean;
  locale: Locale;
  words: TopicsWords;
}) {
  const most = Math.max(1, ...all.map((topic) => topic.recent));
  const id = ANCHORS[group];
  const each = { locale, words };
  const [first, second] = halves(rows);
  return (
    <section
      id={id}
      tabIndex={-1}
      aria-labelledby={`${id}-title`}
      data-topics-group={group}
      data-count={rows.length}
      className="mt-7 scroll-mt-4 outline-none lg:mt-9"
    >
      <div className="mx-1 mb-3 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id={`${id}-title`} className="max-w-full flex-none text-[22px] font-bold leading-[28px] text-ink">
          {words.groups[group]}
        </h2>
        {/* What every number on the page counts, said once, beside the first heading. */}
        {lead && (
          <p className="text-[15px] leading-[20px] text-ink-2" data-topics-basis="">
            {words.basis[all[0]?.basis ?? "all"]}
          </p>
        )}
      </div>
      {group === "genre" ? (
        <div
          className="card overflow-hidden px-4 py-1 lg:grid lg:grid-cols-2 lg:gap-x-12 lg:px-7 lg:py-2"
          style={{ "--name": `${nameWidth(all.map((topic) => topic.label))}em`, "--count": `${Math.max(3, count(most).length)}ch` } as CSSProperties}
        >
          <ol>
            {first.map((topic) => (
              <Country key={topic.slug} topic={topic} rank={all.indexOf(topic) + 1} most={most} fresh={fresh} {...each} />
            ))}
          </ol>
          {second.length > 0 && (
            <ol start={first.length + 1} className="max-lg:border-t max-lg:border-line-soft">
              {second.map((topic) => (
                <Country key={topic.slug} topic={topic} rank={all.indexOf(topic) + 1} most={most} fresh={fresh} {...each} />
              ))}
            </ol>
          )}
        </div>
      ) : group === "field" ? (
        <ul
          className="grid grid-cols-[repeat(auto-fill,minmax(max(var(--tile),100px),1fr))] gap-2 lg:grid-cols-[repeat(auto-fill,minmax(max(var(--tile)+8px,15%),1fr))] lg:gap-3"
          style={{ "--tile": `${Math.ceil(nameWidth(all.map((topic) => topic.label)) * 17) + 24}px` } as CSSProperties}
        >
          {rows.map((topic) => (
            <Metal key={topic.slug} topic={topic} most={most} {...each} />
          ))}
        </ul>
      ) : (
        <div className="card overflow-hidden px-4 py-1 lg:px-7 lg:py-2">
          <ul className="grid grid-cols-[minmax(0,1fr)] lg:grid-cols-3 lg:gap-x-12 [&>li:first-child]:border-t-0 lg:[&>li:nth-child(-n+3)]:border-t-0">
            {rows.map((topic) => (
              <Name key={topic.slug} topic={topic} {...each} />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/**
 * The find box. Its text is the `q` of the address, so a found list survives going on to a topic and back, and the
 * box works as a plain form without scripts. While an input method is composing (pinyin on its way to 铜), the list
 * waits for the finished text instead of flickering through the letters typed so far.
 */
function useFind() {
  const [params, setParams] = useSearchParams();
  const applied = params.get("q") ?? "";
  const [text, setText] = useState(applied);
  const [touched, setTouched] = useState(false);
  const composing = useRef(false);
  // What was typed is ahead of the address, however slow the device; the box follows it only where something else has
  // changed it: Back, or a link to this page.
  const { key, state } = useLocation();
  const typed = useNavigationType() === "REPLACE" && state?.typed === true;
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once at each step.
  useEffect(() => {
    if (!typed) setText(applied);
  }, [key]);
  const apply = (next: string) => {
    setTouched(true);
    setParams(
      (now) => {
        const kept = new URLSearchParams(now);
        if (next) kept.set("q", next);
        else kept.delete("q");
        kept.delete("g");
        return kept;
      },
      { replace: true, preventScrollReset: true, state: { typed: true } },
    );
  };
  const type = (next: string) => {
    setText(next);
    if (!composing.current) apply(next);
  };
  // What was held back while there was no network goes with the next press of Enter, or when it is there again.
  const again = () => text !== applied && type(text);
  useRetrying(text !== applied, again);
  return {
    text,
    applied,
    /** Whether anything has been looked for since the page was opened. */
    touched,
    type,
    again,
    clear: () => type(""),
    composition: {
      onCompositionStart: () => {
        composing.current = true;
      },
      onCompositionEnd: (event: { currentTarget: HTMLInputElement }) => {
        composing.current = false;
        type(event.currentTarget.value);
      },
    },
  };
}

export default function TopicsPage({ loaderData }: Route.ComponentProps) {
  const { topics } = loaderData;
  const location = useLocation();
  const locale = localeOf(location.pathname);
  const words = topicsWords(locale);
  const waited = useRef(topics === null).current;
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const find = useFind();
  const input = useRef<HTMLInputElement>(null);
  const cross = usePresence<HTMLButtonElement>(find.text !== "");
  const showAll = () => {
    find.clear();
    input.current?.focus();
  };

  const all = arrange(topics ?? []);
  const present = GROUPS.filter((group) => all[group].length > 0);
  const shown = Object.fromEntries(GROUPS.map((group) => [group, all[group].filter((topic) => matches(topic, find.applied))])) as Record<Group, Topic[]>;
  const found = GROUPS.flatMap((group) => shown[group]);
  const finding = needle(find.applied) !== "";

  // The old page's `?g=company` addresses: the group is a section here, so the page opens at it, unless it was left
  // further down and is come back to.
  const wanted = groupOf(params.get("g"));
  useEffect(() => {
    if (wanted && !window.location.hash && window.scrollY === 0) document.getElementById(ANCHORS[wanted])?.scrollIntoView();
  }, [wanted]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // Enter with one topic left is "that one".
    if (finding && found.length === 1 && found[0]) void navigate(localizedPath(`/topics/${found[0].slug}`, locale));
    else {
      find.again();
      input.current?.blur();
    }
  };

  return (
    <article data-topics="" className="pb-12">
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 pt-5 lg:pt-1">
        <h1 data-page-title="" className="text-[34px] font-bold leading-[41px] text-ink">
          {words.title}
        </h1>
        {present.length > 0 && (
          <search className="w-full lg:w-[360px]">
            <form method="get" action={localizedPath("/topics", locale)} onSubmit={submit} className="relative">
              <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-4 grid place-items-center text-ink-3">
                <Icon name="search" size={18} />
              </span>
              <input
                ref={input}
                type="search"
                name="q"
                value={find.text}
                onChange={(event) => find.type(event.currentTarget.value)}
                {...find.composition}
                enterKeyHint="search"
                autoComplete="off"
                autoCapitalize="off"
                spellCheck={false}
                maxLength={40}
                placeholder={present.includes("project") ? words.findProjects : words.find}
                aria-label={present.includes("project") ? words.findProjects : words.find}
                data-topics-find=""
                className="card h-11 w-full rounded-full pl-11 pr-11 text-[17px] leading-[22px] text-ink placeholder:text-ink-3 [&::-webkit-search-cancel-button]:hidden"
              />
              {cross.mounted && (
                <button
                  ref={cross.ref}
                  data-on={cross.on}
                  type="button"
                  aria-label={words.clear}
                  onClick={showAll}
                  className="mark press absolute inset-y-0 right-0 grid w-11 place-items-center rounded-full text-ink-3"
                >
                  <Icon name="close" size={16} />
                </button>
              )}
            </form>
          </search>
        )}
      </header>

      {topics === null ? (
        <div role="status" className="card mt-5 flex flex-col items-center gap-4 px-6 py-12 text-center lg:mt-8" data-topics-unavailable="">
          <p className="text-[17px] font-semibold leading-[22px] text-ink-2">{words.unavailable}</p>
          <Retry main missing />
        </div>
      ) : present.length === 0 ? (
        <div className="card mt-5 flex flex-col items-center gap-4 px-6 py-12 text-center lg:mt-8" data-topics-empty="">
          <p className="text-[17px] font-semibold leading-[22px] text-ink-2">{words.empty}</p>
          <Link to={localizedPath("/all", locale)} className={`${ACTION} bg-accent text-accent-contrast`}>
            {words.toFeed}
          </Link>
        </div>
      ) : (
        <div className={waited ? "fade-in" : undefined}>
          <p role="status" className="sr-only" data-topics-found={finding ? found.length : ""}>
            {finding && found.length > 0 ? fill(words.found, { count: found.length }) : ""}
          </p>
          {present.length > 1 && (
            <nav aria-label={words.jump} data-topics-jump="" className="mt-4 flex flex-wrap gap-2 lg:mt-5">
              {present.map((group) => {
                const here = shown[group].length;
                return (
                  <a
                    key={group}
                    href={`#${ANCHORS[group]}`}
                    aria-disabled={here === 0 || undefined}
                    tabIndex={here ? undefined : -1}
                    onClick={(event) => {
                      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                      event.preventDefault();
                      goToPart(ANCHORS[group]);
                      document.getElementById(ANCHORS[group])?.focus({ preventScroll: true });
                    }}
                    className="press inline-flex min-h-[44px] items-center gap-1.5 rounded-full bg-bg-sunk px-4 text-[15px] font-medium leading-[20px] text-ink aria-disabled:pointer-events-none aria-disabled:opacity-40 dark:bg-bg-muted/60"
                  >
                    {words.groups[group]}
                    {/* As wide as the whole group's number, so that no letter typed moves the chips. */}
                    <span className="text-ink-3 tabular-nums" style={{ minWidth: `${count(all[group].length).length}ch` }}>
                      <Swap id={here} roll>
                        {count(here)}
                      </Swap>
                    </span>
                  </a>
                );
              })}
            </nav>
          )}
          {finding && found.length === 0 ? (
            <div className="card mt-5 flex flex-col items-center gap-4 px-6 py-12 text-center lg:mt-8" data-topics-none="">
              <p role="status" className="max-w-full break-words text-[17px] font-semibold leading-[22px] text-ink-2">
                {fill(words.none, { text: find.applied.trim() })}
              </p>
              <button type="button" onClick={showAll} className={`${ACTION} bg-accent text-accent-contrast`}>
                {words.showAll}
              </button>
            </div>
          ) : (
            present
              .filter((group) => shown[group].length > 0)
              .map((group, at) => (
                <Section key={group} group={group} rows={shown[group]} all={all[group]} lead={at === 0} fresh={!find.touched} locale={locale} words={words} />
              ))
          )}
        </div>
      )}
    </article>
  );
}
