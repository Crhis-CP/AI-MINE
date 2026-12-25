// One report, laid out as a paper: its head, the front page (what leads, what else to see and what is on which page), a
// page for each section in two columns, the issues before and after, and at its end how it was made. Rules part the
// stories, not cards: line-strong under a page's name, line between stories, each as tall as the one beside it.
import type { ReportCitation, ReportDetail, ReportNavigationEntry } from "@amp/contracts/site";
import type { ReactNode } from "react";
import { fullDateTime, newsSourceDate, shortSourceName } from "../../shared/format.ts";
import { IntentLink, Link } from "../parts/link.tsx";
import { Opens } from "../parts/opens.tsx";
import type { Shared } from "../parts/share.tsx";
import { Icon } from "../shell/icons.tsx";
import { dayLabel, neighbourLabel, reportPath, shortDay } from "./dates.ts";
import { Masthead } from "./masthead.tsx";
import { Archive, PAST, ReportShell } from "./shell.tsx";
import { leadBy, useReport } from "./view.ts";
import type { ReportWords } from "./words.ts";

const keyOf = (story: ReportCitation) => story.itemId ?? story.title;
const anchorOf = (story: ReportCitation) => (story.itemId ? `r-${story.itemId}` : undefined);
const TOPIC = "text-[13px] font-semibold leading-[18px] text-accent";
const ASIDE = "text-[17px] font-bold leading-6 text-ink";
/** The whole of a story opens it; what else can be pressed in it lies above. */
const OPENS = "feed-title after:absolute after:inset-0 after:content-[''] hover:text-accent";

interface Page {
  id: string;
  label: string;
  summary: string | null;
  items: ReportCitation[];
}

/** The story that leads: the one the issue names, or for a daily without a named lead its first. */
function leadOf(report: ReportDetail): ReportCitation | null {
  if (report.leadItemId) return report.stories.find((story) => story.itemId === report.leadItemId && story.available) ?? null;
  if (report.lead || report.kind !== "daily") return null;
  return report.highlights[0] ?? report.sections.find(({ items }) => items.length > 0)?.items[0] ?? null;
}

/** The sections as pages. A story told twice stands on the first of them, and the one that leads on none. */
function pagesOf(report: ReportDetail, leading: ReportCitation | null): Page[] {
  const told = new Set(leading ? [keyOf(leading)] : []);
  return report.sections
    .map(({ label, summary, items }, i) => ({
      id: `s-${i + 1}`,
      label,
      summary,
      items: items.filter((story) => !told.has(keyOf(story)) && told.add(keyOf(story))),
    }))
    .filter(({ items }) => items.length > 0);
}

/** What is on which page, for the front page and for a phone's sheet. */
function contentsOf(report: ReportDetail, words: ReportWords) {
  return [
    ...pagesOf(report, leadOf(report)).map(({ id, label, items }) => ({ id, label: words.section(label), count: words.items(items.length) })),
    ...(report.flashes.length ? [{ id: "s-flash", label: words.briefs, count: words.briefItems(report.flashes.length) }] : []),
  ];
}

/** An issue among the others. `opened`: by its own address, to be read by itself. */
export function Issue({ report, index, today, base, opened = false, children }: IssueProps) {
  const { words, to } = useReport();
  const shared = { title: report.title, url: `${base}${to(reportPath(report.kind, report.key))}` };
  return (
    <ReportShell
      kind={report.kind}
      index={index}
      current={report.key}
      today={today}
      shared={opened ? shared : undefined}
      sections={opened ? contentsOf(report, words) : undefined}
    >
      {children}
      <Paper report={report} index={index} shared={shared} />
    </ReportShell>
  );
}
type IssueProps = { report: ReportDetail; index: ReportNavigationEntry[]; today: string; base: string; opened?: boolean; children?: ReactNode };

function Paper({ report, index, shared }: { report: ReportDetail; index: ReportNavigationEntry[]; shared: Shared }) {
  const { words } = useReport();
  const { kind, flashes } = report;
  const leading = leadOf(report);
  const pages = pagesOf(report, leading);
  const count = pages.reduce((sum, { items }) => sum + items.length, leading ? 1 : 0);
  const empty = !count && !flashes.length;
  const quiet = empty && kind === "daily" && report.generationStatus === "summary" ? report.lead : null;
  return (
    <article className="@container">
      <Masthead report={report} index={index} shared={shared} figures={!quiet} />
      {!!report.corrections?.length && <Corrections list={report.corrections} />}
      {quiet ? (
        <section aria-label={words.about} className="py-10 @[880px]:py-14">
          <h2 className="text-pretty text-[34px] font-bold leading-[44px] text-ink">{quiet.title}</h2>
          <p className="mt-4 max-w-2xl text-[17px] leading-[30px] text-ink-2">{quiet.leadParagraph}</p>
        </section>
      ) : empty ? (
        <p className="py-14 text-center text-[15px] leading-[22px] text-ink-3">{words.nothing}</p>
      ) : (
        <FrontPage report={report} pages={pages} leading={leading} count={count} />
      )}
      {pages.map(({ id, label, summary, items }, i) => (
        <PaperPage key={id} id={id} number={i + 1} title={words.section(label)}>
          {summary && (
            <p className="border-b border-line py-5 text-[17px] leading-[30px] text-ink-2">
              <b className="mr-2 font-semibold text-accent">{words.sectionGuide}</b>
              {summary}
            </p>
          )}
          <Pairs items={items}>{(story, pressed) => <Story story={story} dated={kind !== "daily"} className={pressed} />}</Pairs>
        </PaperPage>
      ))}
      {flashes.length > 0 && <Briefs number={pages.length + 1} list={flashes} />}
      <Neighbours report={report} index={index} />
      {kind !== "daily" && index.length > 1 && (
        <section id={PAST} tabIndex={-1} aria-labelledby={`${PAST}-t`} className="scroll-mt-14 pt-10 outline-none lg:hidden">
          <h2 id={`${PAST}-t`} className={`${ASIDE} mb-2`}>
            {words.pastOf(kind)}
          </h2>
          <Archive id="report-issue-phone" kind={kind} index={index} lit={report.key} />
        </section>
      )}
      <Colophon report={report} made={quiet ? "quiet" : madeOf(report)} />
    </article>
  );
}

/** The latest correction and when it was made; the ones before it are folded away. Late reports joining an issue are none (Owner 2026-11-06). */
function Corrections({ list }: { list: NonNullable<ReportDetail["corrections"]> }) {
  const { words, contentLang } = useReport();
  const [latest, ...earlier] = [...list].reverse();
  return (
    <section aria-labelledby="report-corrections" className="border-b border-line py-3 text-[15px] leading-[25px] text-ink-3">
      <p>
        <b id="report-corrections" className="font-semibold text-ink-2">
          {words.corrected}
        </b>{" "}
        · <time dateTime={latest!.at}>{fullDateTime(latest!.at)}</time>
        {words.beijing} <span lang={contentLang}>{latest!.reason}</span>
      </p>
      {earlier.length > 0 && (
        <Opens name="corrections" label={words.correctedBefore(earlier.length)}>
          <ol className="space-y-1 pb-2">
            {earlier.map(({ revision, reason, at }) => (
              <li key={`${revision}-${at}`}>
                <time dateTime={at}>{fullDateTime(at)}</time> <span lang={contentLang}>{reason}</span>
              </li>
            ))}
          </ol>
        </Opens>
      )}
    </section>
  );
}

function FrontPage({ report, pages, leading, count }: { report: ReportDetail; pages: Page[]; leading: ReportCitation | null; count: number }) {
  const { words, contentLang, to } = useReport();
  const { kind, lead } = report;
  const own = lead?.title ?? leading?.title;
  const dek = lead?.leadParagraph ?? leading?.summary ?? report.overview;
  const highlights = report.highlights.filter((story) => !leading || keyOf(story) !== keyOf(leading)).slice(0, 3);
  const placed = new Set(pages.flatMap(({ items }) => items.map(({ itemId }) => itemId)));
  const contents = contentsOf(report, words);
  return (
    <section aria-label={words.front} className="grid @[880px]:grid-cols-[minmax(0,1fr)_300px] @[1040px]:grid-cols-[minmax(0,1fr)_340px]">
      <div
        id={leading ? anchorOf(leading) : undefined}
        className="min-w-0 scroll-mt-14 py-6 @[880px]:border-r @[880px]:border-line @[880px]:py-9 @[880px]:pr-10 lg:scroll-mt-6"
      >
        <p className={TOPIC}>{kind === "daily" ? words.top : words.guide}</p>
        <h2
          lang={own ? contentLang : undefined}
          className="mt-3 text-pretty text-[34px] font-bold leading-[44px] text-ink [overflow-wrap:anywhere] @[1040px]:text-[44px] @[1040px]:leading-[56px]"
        >
          {leading?.itemId ? (
            <IntentLink to={to(`/items/${leading.itemId}`)} className="hover:text-accent">
              {own}
            </IntentLink>
          ) : (
            (own ?? words.events(kind, count))
          )}
        </h2>
        {dek && (
          <p lang={contentLang} className="mt-4 text-[17px] leading-[30px] text-ink-2 @[880px]:mt-5">
            {dek}
          </p>
        )}
        {leading && (
          <>
            <Outlet story={leading} className="mt-4" />
            <Ways story={leading} />
          </>
        )}
      </div>
      <aside className="min-w-0 border-t border-line py-6 @[880px]:border-t-0 @[880px]:py-9 @[880px]:pl-8">
        {highlights.length > 0 && (
          <>
            <h2 className={ASIDE}>{words.highlights[kind]}</h2>
            <ol className="mb-7 mt-1 divide-y divide-line">
              {highlights.map((story, i) => {
                const here = placed.has(story.itemId) ? anchorOf(story) : undefined;
                const inside = (
                  <>
                    <span className="num w-5 shrink-0 text-[22px] font-bold leading-7 text-accent">{i + 1}</span>
                    <span className="min-w-0">
                      <span lang={contentLang} className="block text-pretty text-[15px] font-semibold leading-[24px] text-ink">
                        {story.title}
                      </span>
                      <span className="block truncate text-[13px] leading-[18px] text-ink-4">{shortSourceName(story.sourceName)}</span>
                    </span>
                  </>
                );
                const row = "press-row -mx-2 flex gap-3 rounded-tile px-2 py-3 hover:bg-bg-sunk/70";
                return (
                  <li key={keyOf(story)}>
                    {here ? (
                      <a href={`#${here}`} onClick={leadBy(here)} className={row}>
                        {inside}
                      </a>
                    ) : story.itemId ? (
                      <IntentLink to={to(`/items/${story.itemId}`)} className={row}>
                        {inside}
                      </IntentLink>
                    ) : (
                      <a href={story.sourceUrl} target="_blank" rel="noopener noreferrer" className={row}>
                        {inside}
                      </a>
                    )}
                  </li>
                );
              })}
            </ol>
          </>
        )}
        {contents.length > 0 && (
          <nav aria-label={words.contents}>
            <h2 className={ASIDE}>{words.contents}</h2>
            <ol className="mt-1">
              {contents.map(({ id, label, count }, i) => (
                <li key={id}>
                  <a
                    href={`#${id}`}
                    onClick={leadBy(id)}
                    className="press-row -mx-2 flex min-h-11 items-center gap-3 rounded-tile px-2 text-[15px] lg:min-h-9 text-ink-2 hover:bg-bg-sunk/70"
                  >
                    <span className="num w-5 shrink-0 font-bold text-ink">{i + 1}</span>
                    <span className="min-w-0 flex-1 truncate">{label}</span>
                    <span className="num shrink-0 text-[13px] text-ink-4">{count}</span>
                  </a>
                </li>
              ))}
            </ol>
          </nav>
        )}
      </aside>
    </section>
  );
}

/** Who told it, and whether it is their own news; `date` stands at the line's end. */
function Outlet({ story, date, className = "" }: { story: ReportCitation; date?: ReactNode; className?: string }) {
  const { words, contentLang } = useReport();
  return (
    <p className={`flex min-h-[18px] items-center gap-2 text-[13px] leading-[18px] text-ink-3 ${className}`}>
      <span lang={contentLang} className="truncate">
        {shortSourceName(story.sourceName)}
      </span>
      {story.firstParty && <span className="shrink-0 rounded-full bg-accent-soft px-1.5 font-semibold text-accent">{words.firstHand}</span>}
      {date}
    </p>
  );
}

/** From a story to its original, to the issue that told of it before, and to what else was reported of the same event. */
function Ways({ story }: { story: ReportCitation }) {
  const { words, contentLang, to } = useReport();
  const { sources, followUp, related } = story;
  const link = "hit z-10 inline-flex items-center gap-1 hover:text-accent";
  return (
    <div className="mt-auto pt-3 text-[13px] leading-[18px] text-ink-3">
      <p className="flex flex-wrap gap-x-4 gap-y-2">
        <a
          href={story.sourceUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={words.readOriginal(shortSourceName(story.sourceName), story.title)}
          className={`${link} font-semibold text-ink-2`}
        >
          {words.original} <Icon name="external" size={14} />
        </a>
        {!!sources && sources > 1 && <span>{words.sources(sources)}</span>}
        {followUp && (
          <Link to={to(`/daily/${followUp}`)} className={`${link} num`}>
            {words.before(followUp)}
          </Link>
        )}
      </p>
      {!!related?.length && (
        <Opens name={`related-${keyOf(story)}`} label={words.related(related.length)} className="relative z-10 -mb-2 mt-1">
          <ul className="space-y-2 border-l border-line pb-1 pl-3 text-[15px] leading-6">
            {related.map((entry, i) => (
              <li key={entry.itemId ?? i} className="[overflow-wrap:anywhere]">
                {entry.available && entry.itemId ? (
                  <>
                    <IntentLink lang={contentLang} to={to(`/items/${entry.itemId}`)} className="text-ink-2 hover:text-accent">
                      {entry.title}
                    </IntentLink>
                    <span className="ml-2 text-[13px] text-ink-4">{shortSourceName(entry.sourceName)}</span>
                  </>
                ) : (
                  words.relatedGone
                )}
              </li>
            ))}
          </ul>
        </Opens>
      )}
    </div>
  );
}

function Story({ story, dated, className }: { story: ReportCitation; dated: boolean; className: string }) {
  const { words, english, contentLang, to } = useReport();
  const date = dated ? newsSourceDate(story.sourceTime, story.publishedAt) : null;
  return (
    <article id={anchorOf(story)} tabIndex={-1} className={`relative flex min-w-0 scroll-mt-14 flex-col py-5 outline-none lg:scroll-mt-6 ${className}`}>
      <Outlet
        story={story}
        date={
          date && (
            <time dateTime={date.dateTime} className="num ml-auto shrink-0 text-ink-4">
              {date.dateOnly ? dayLabel(date.dateTime, english) : shortDay(date.dateTime, english)}
            </time>
          )
        }
      />
      {story.available ? (
        <>
          <h3 lang={contentLang} className="mt-2 text-pretty text-[17px] font-bold leading-[26px] text-ink [overflow-wrap:anywhere]">
            {story.itemId ? (
              <IntentLink to={to(`/items/${story.itemId}`)} className={OPENS}>
                {story.title}
              </IntentLink>
            ) : (
              story.title
            )}
          </h3>
          {story.summary && (
            <p lang={contentLang} className="mt-1.5 line-clamp-4 text-[15px] leading-[26px] text-ink-2 [overflow-wrap:anywhere]">
              {story.summary}
            </p>
          )}
          <Ways story={story} />
        </>
      ) : (
        <p className="mt-2 text-[15px] leading-6 text-ink-4">
          <span lang={contentLang} className="line-through">
            {story.title}
          </span>{" "}
          · {words.gone}
        </p>
      )}
    </article>
  );
}

/** Lit when pressed, a story reaches a little past its words; the rules round it do not. */
const PRESSED = "press-row -mx-4 px-4";

/** Two beside each other where the paper is wide enough, with a rule between them and one under both. */
export function Pairs<T>({ items, children }: { items: T[]; children: (item: T, pressed: string) => ReactNode }) {
  const rows = Array.from({ length: Math.ceil(items.length / 2) }, (_, i) => items.slice(i * 2, i * 2 + 2));
  return rows.map((row, i) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: a row is its place.
    <div key={i} className="grid divide-y divide-line border-b border-line @[760px]:grid-cols-2 @[760px]:divide-x @[760px]:divide-y-0">
      {row.map((item, side) => (
        <div key={side ? "right" : "left"} className={`grid min-w-0 ${side ? "@[760px]:pl-8" : "@[760px]:pr-8"}`}>
          {children(item, PRESSED)}
        </div>
      ))}
    </div>
  ));
}

/** A page of the paper under its number and name. */
export function PaperPage({ id, number, title, note, children }: { id: string; number?: number; title: string; note?: string; children: ReactNode }) {
  return (
    <section id={id} tabIndex={-1} aria-labelledby={`${id}-t`} className="scroll-mt-14 pt-10 outline-none @[880px]:pt-14 lg:scroll-mt-6">
      <header className="flex items-baseline gap-3 border-b border-line-strong pb-2.5">
        {number && <span className="num text-[22px] font-bold leading-7 text-accent">{number}</span>}
        <h2 id={`${id}-t`} className="min-w-0 text-[22px] font-bold leading-7 text-ink">
          {title}
        </h2>
        {note && <span className="num ml-auto text-[13px] text-ink-4">{note}</span>}
      </header>
      {children}
    </section>
  );
}

function Briefs({ number, list }: { number: number; list: ReportCitation[] }) {
  const { words, contentLang, to } = useReport();
  return (
    <PaperPage id="s-flash" number={number} title={words.briefs}>
      <ul className="@[760px]:columns-2 @[760px]:gap-x-12 @[760px]:[column-rule:1px_solid_var(--line)] @[1040px]:columns-3">
        {list.map((story, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: an issue's briefs never move, and two may be of one story.
          <li key={`${keyOf(story)}-${i}`} className="break-inside-avoid border-b border-line text-[15px] leading-6">
            <div className="press-row relative -mx-2 rounded-tile px-2 py-3">
              {story.itemId ? (
                <IntentLink lang={contentLang} to={to(`/items/${story.itemId}`)} className={`${OPENS} text-ink`}>
                  {story.title}
                </IntentLink>
              ) : (
                <span lang={contentLang} className="text-ink">
                  {story.title}
                </span>
              )}{" "}
              <span className="whitespace-nowrap text-[13px] text-ink-4">{shortSourceName(story.sourceName)}</span>
            </div>
          </li>
        ))}
      </ul>
    </PaperPage>
  );
}

function Neighbours({ report: { kind, prev, next }, index }: { report: ReportDetail; index: ReportNavigationEntry[] }) {
  const { words, english, contentLang, to } = useReport();
  const way = (key: string, direction: "prev" | "next") => (
    <IntentLink
      to={to(reportPath(kind, key))}
      className={`${PRESSED} flex min-w-0 flex-col gap-1.5 py-5 hover:text-accent ${direction === "next" ? "items-end text-right" : ""}`}
    >
      <span className="num inline-flex items-center gap-1 text-[13px] leading-[18px] text-ink-4">
        {direction === "prev" && <Icon name="arrowLeft" size={14} />}
        {neighbourLabel(kind, key, direction, english)}
        {direction === "next" && <Icon name="arrowRight" size={14} />}
      </span>
      <span lang={contentLang} className="line-clamp-2 text-pretty text-[17px] font-bold leading-[26px]">
        {index.find((issue) => issue.key === key)?.title ?? words.untitled(kind, key)}
      </span>
    </IntentLink>
  );
  return (
    <nav aria-label={words.neighbours[kind]} className="mt-14 grid grid-cols-2 divide-x divide-line border-y border-line-strong text-ink">
      <div className="grid min-w-0 pr-4 @[760px]:pr-8">{prev && way(prev, "prev")}</div>
      <div className="grid min-w-0 pl-4 @[760px]:pl-8">{next && way(next, "next")}</div>
    </nav>
  );
}

const madeOf = ({ kind, generationStatus: status }: ReportDetail): keyof ReportWords["made"] =>
  status === "ready" ? (kind === "daily" ? "picks" : "written") : status === "pending" || status === "failed" ? "waiting" : "summary";

/** The end of the issue: what it covers, when and how it was made, and where the earlier ones are. */
function Colophon({ report, made }: { report: ReportDetail; made: keyof ReportWords["made"] }) {
  const { words, to } = useReport();
  const daily = report.kind === "daily";
  const link = "hit font-semibold text-ink-2 hover:text-accent";
  return (
    <footer className="mx-auto max-w-[46em] space-y-1.5 py-9 text-center text-[13px] leading-5 text-ink-4">
      <p className="mb-3 text-[15px] font-semibold text-ink-3">{words.end}</p>
      <p>{words.covers(fullDateTime(report.windowStart), fullDateTime(report.windowEnd), daily)}</p>
      {daily && (
        <p>
          {words.dated}{" "}
          <Link to={to("/")} className={link}>
            {words.latestPicks}
          </Link>
        </p>
      )}
      <p>
        {words.published(fullDateTime(report.firstPublishedAt ?? report.generatedAt), report.lastRevisedAt ? fullDateTime(report.lastRevisedAt) : null)} ·{" "}
        {words.made[made]} · {words.assisted}
      </p>
      <p>
        {words.colophon(report.kind)}
        {daily && (
          <>
            {" · "}
            <Link to={to("/daily/archive")} className={link}>
              {words.bound}
            </Link>
          </>
        )}
      </p>
    </footer>
  );
}
