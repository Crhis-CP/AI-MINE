// How the event unfolded (TASK-1043): a picture of the reports by day, then either its steps, one per development with
// its reports folded under it, or every report on its own. A day in the picture is read by pointing at it, and pressing
// it narrows the reports to it.
import { type CSSProperties, useEffect, useMemo, useRef } from "react";
import { beijingDate } from "@amp/contracts/time";
import { PillTabs } from "../feed/ui.tsx";
import { IntentLink } from "../parts/link.tsx";
import { Collapse, Swap } from "../parts/motion.tsx";
import { feedWords } from "../feed/words.ts";
import { useEntryState } from "../lib/entry-state.ts";
import { grow, still, TIME, track } from "../lib/motion.ts";
import { outletName } from "../lib/outlet.ts";
import { beads } from "../parts/beads.tsx";
import { useMore } from "../parts/more.tsx";
import { nearestIn, ScrubPlot, ScrubTip, useScrub } from "../parts/scrub.tsx";
import { Section } from "../parts/section.tsx";
import { Select } from "../parts/select.tsx";
import { Icon } from "../shell/icons.tsx";
import type { SinceLast } from "./actions.tsx";
import { type DayStrip, dayStrip, listedReports, officialReports, type Report, reportTime, type Step, type Story, stepReports } from "./model.ts";
import { Byline, Calm, useMarks } from "./parts.tsx";
import { SECTION } from "./sections.ts";
import { useStoryView } from "./view.tsx";

export type Filter = "all" | "official" | "featured";
type View = "steps" | "reports";

/**
 * What the reader has the section showing; kept by the page, because the headline opens it on a step and the evidence
 * on the official reports.
 */
export function useTimelineState() {
  const [view, setView] = useEntryState<View>("timeline", "steps");
  const [openSteps, setOpenSteps] = useEntryState<string[]>("open-steps", []);
  const [filter, setFilter] = useEntryState<Filter>("filter", "all");
  const [day, setDay] = useEntryState<string | null>("day", null);
  /** What stood here before a day was chosen. */
  const [before, setBefore] = useEntryState<{ view: View; filter: Filter }>("before-day", { view, filter });
  const showReports = (next: { filter?: Filter; day?: string | null }) => {
    setView("reports");
    setFilter(next.filter ?? "all");
    setDay(next.day ?? null);
  };
  return {
    view,
    openSteps,
    filter,
    day,
    setView,
    toggleStep: (id: string) => setOpenSteps(openSteps.includes(id) ? openSteps.filter((open) => open !== id) : [...openSteps, id]),
    showStep: (id: string) => {
      setView("steps");
      if (!openSteps.includes(id)) setOpenSteps([...openSteps, id]);
    },
    showReports,
    /** The reports of one day; the same day again brings back what they took the place of. */
    pickDay: (picked: string) => {
      const chosen = view === "reports" ? day : null;
      if (chosen === null) setBefore({ view, filter });
      if (chosen !== picked) return showReports({ day: picked });
      setView(before.view);
      setFilter(before.filter);
      setDay(null);
    },
  };
}
export type TimelineState = ReturnType<typeof useTimelineState>;

const STEPS_SHOWN = 6;
const STEPS_MORE = 30;
const REPORTS_SHOWN = 8;
const REPORTS_MORE = 20;
const STEP_REPORTS_SHOWN = 5;

interface TimelineProps {
  story: Story;
  state: TimelineState;
  /** What is new to a reader who tracks the event (useReaderPlace). */
  since: SinceLast;
}

export function Timeline({ story, state, since, className }: TimelineProps & { className?: string }) {
  const panel = useRef<HTMLDivElement>(null);
  /** Makes `change` to what is listed: rows that stay go to their new places, another list altogether comes in as one, and the card follows. */
  const turn = (change: () => void) => {
    const area = panel.current!,
      list = area.firstElementChild;
    const play = track(area);
    grow(area, change);
    if (area.firstElementChild === list) play();
    else if (!still()) area.firstElementChild?.animate([{ opacity: 0 }, { opacity: 1 }], { duration: TIME.quick, easing: "ease" });
  };
  const { words, locale, today } = useStoryView();
  const strip = useMemo(() => dayStrip(story.reports, story.report_count, today), [story.reports, story.report_count, today]);
  // An address shared from the old page's "全部报道" opens on the reports.
  const showReports = useRef(state.showReports);
  showReports.current = state.showReports;
  useEffect(() => {
    if (window.location.hash === `#${SECTION.reports}`) showReports.current({});
  }, []);

  if (story.report_count < 2)
    return (
      <Section id={SECTION.timeline} title={words.unfolded} lead className={className}>
        <span id={SECTION.reports} className="absolute" />
        {story.status !== "settled" && <Calm title={words.firstReport}>{words.firstReportText}</Calm>}
        <ol className="mt-2">
          {story.reports.map((report) => (
            <ReportRow key={report.id} report={report} />
          ))}
        </ol>
      </Section>
    );
  return (
    <Section
      id={SECTION.timeline}
      title={words.unfolded}
      lead
      className={className}
      end={
        <PillTabs
          size="lg"
          layoutId="story-timeline"
          label={words.unfolded}
          active={state.view}
          onSelect={(key) => turn(() => (key === "reports" ? state.showReports({ filter: state.filter, day: state.day }) : state.setView("steps")))}
          items={[
            { key: "steps", label: words.steps(story.developments.length) },
            { key: "reports", label: words.reports(story.report_count) },
          ]}
          locale={locale}
          words={feedWords(locale)}
        />
      }
    >
      <span id={SECTION.reports} className="absolute" />
      {strip && <Strip strip={strip} day={state.view === "reports" ? state.day : null} onDay={(day) => turn(() => state.pickDay(day))} />}
      <div ref={panel} className={`relative ${strip ? "" : "mt-4"}`}>
        {state.view === "steps" ? <Steps story={story} state={state} since={since} /> : <Reports story={story} state={state} turn={turn} />}
      </div>
    </Section>
  );
}

/** Reports by day, a bead each. The busiest day carries its number; the others say theirs when pointed at. */
function Strip({ strip, day: chosen, onDay }: { strip: DayStrip; day: string | null; onDay: (day: string) => void }) {
  const { words, day, today } = useStoryView();
  const { days, unit } = strip;
  const from = days[0]!.day,
    to = days.at(-1)!.day;
  const busiest = days.reduce((a, b) => (b.count > a.count ? b : a));
  const nameOf = (date: string) => (date === today ? words.today : day(date));
  const label = `${strip.recentOnly ? words.perDayRecent(days.length) : words.perDay}${unit > 1 ? ` · ${words.oneBead(unit)}` : ""}`;
  // Only the days with reports are read: a finger between two of them means the nearer one.
  const told = days.flatMap((entry, i) => (entry.count > 0 ? [{ ...entry, x: (i + 0.5) / days.length }] : []));
  const kept = told.findIndex((entry) => entry.day === chosen);
  const rest = kept < 0 ? told.length - 1 : kept;
  const scrub = useScrub({ count: told.length, nearest: nearestIn(told.map(({ x }) => x)), rest, onPick: (i) => onDay(told[i]!.day) });
  const read = scrub.at === null ? null : told[scrub.at]!;
  const spoken = told[scrub.now]!;
  return (
    <figure className="ev-strip mb-5 mt-4" style={{ "--days": days.length } as CSSProperties}>
      <ScrubPlot
        scrub={scrub}
        label={`${words.stripSummary(day(from), nameOf(to), nameOf(busiest.day), busiest.count)}${words.stop}${words.pickDay}`}
        said={words.onDay(nameOf(spoken.day), spoken.count)}
        className="ev-strip-days"
      >
        {days.map(({ day: date, count }) => (
          <span key={date} className="ev-strip-day" data-read={date === read?.day ? "" : undefined} data-chosen={date === chosen ? "" : undefined}>
            {date === busiest.day && <span className="num text-[13px] font-semibold leading-[18px] text-ink-3">{count}</span>}
            <span
              className="bead-column"
              style={count ? beads(Math.ceil(count / unit)) : undefined}
              data-none={count ? undefined : ""}
              data-now={date === today ? "" : undefined}
            />
          </span>
        ))}
        <ScrubTip x={read ? read.x : null} top="0px">
          {read && `${nameOf(read.day)} · ${words.count(read.count)}`}
        </ScrubTip>
      </ScrubPlot>
      <figcaption className="num flex justify-between gap-3 border-t border-line-soft pt-1.5 text-[13px] leading-[18px] text-ink-4">
        <span>{day(from)}</span>
        <span>{label}</span>
        <span>{nameOf(to)}</span>
      </figcaption>
    </figure>
  );
}

function Steps({ story, state, since }: TimelineProps) {
  const { words } = useStoryView();
  // A step that came late is in sight from the start, however far down its day puts it.
  const first = story.developments.reduce((end, step, i) => (since.added.includes(step.fact_id) ? Math.max(end, i + 1) : end), STEPS_SHOWN);
  const { list, shown, more } = useMore<HTMLOListElement>({
    name: "steps",
    total: story.developments.length,
    first,
    step: STEPS_MORE,
    say: words.moreSteps,
    className: "ml-8 mt-2",
  });
  const steps = story.developments.slice(0, shown);
  return (
    <div>
      <ol ref={list} className="ev-path">
        {steps.map((step, i) => {
          const leftHere = step.fact_id === since.leftAt,
            added = since.added.includes(step.fact_id);
          return (
            <StepRow
              key={step.fact_id}
              step={step}
              story={story}
              now={i === 0 && story.status !== "settled"}
              leftHere={leftHere}
              added={added}
              sameDay={step.day === steps[i - 1]?.day && !leftHere && !added}
              open={state.openSteps.includes(step.fact_id)}
              onToggle={() => state.toggleStep(step.fact_id)}
            />
          );
        })}
      </ol>
      {more}
    </div>
  );
}

function StepRow({
  step,
  story,
  now,
  leftHere,
  added,
  sameDay,
  open,
  onToggle,
}: {
  step: Step;
  story: Story;
  now: boolean;
  /** What is above it has come since the reader looked before. */
  leftHere: boolean;
  /** It has come since then itself, and stands below. */
  added: boolean;
  sameDay: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const { words, contentLang, day, to } = useStoryView();
  const reports = stepReports(listedReports(story), step);
  const lead = reports.find((report) => report.id === step.representative_id) ?? reports[0];
  // The whole row is the target: its padding reaches into the gap between two steps, never past the middle of it.
  const row = "group -my-[9px] flex w-full items-start gap-4 py-[9px] text-left";
  const title = (
    <span
      lang={contentLang}
      className={`min-w-0 flex-1 text-[17px] leading-[26px] transition-colors group-hover:text-accent ${now ? "font-semibold text-ink" : "text-ink-2"}`}
    >
      {step.title}
    </span>
  );
  return (
    <li
      data-development={step.fact_id}
      data-now={now ? "" : undefined}
      data-left={leftHere ? "" : undefined}
      data-added={added ? "" : undefined}
      data-same-day={sameDay ? "" : undefined}
    >
      {leftHere && <p className="ev-left">{words.leftHere}</p>}
      <p className={sameDay ? "sr-only" : `num pb-0.5 text-[13px] font-semibold leading-[18px] ${now ? "text-accent-ink" : "text-ink-3"}`}>
        {day(step.day)}
        {added && <span className="text-accent-ink"> · {words.added}</span>}
      </p>
      <h3>
        {reports.length > 0 ? (
          <button type="button" aria-expanded={open} onClick={onToggle} className={row}>
            {title}
            <span className="num flex shrink-0 items-center gap-1 text-[13px] leading-[26px] text-ink-4">
              {words.count(step.report_count)}
              <Icon name="chevronDown" size={16} className={`turn ${open ? "rotate-180" : ""}`} />
            </span>
          </button>
        ) : (
          // None of its reports is among those the page lists: straight to the one that stands for it.
          <IntentLink to={to(`/items/${step.representative_id}`)} className={row}>
            {title}
            <span className="num flex shrink-0 items-center gap-1 text-[13px] leading-[26px] text-ink-4">
              {words.count(step.report_count)}
              <Icon name="chevronRight" size={16} />
            </span>
          </IntentLink>
        )}
      </h3>
      <Collapse open={open && reports.length > 0}>
        <StepReports step={step} reports={reports} summary={lead?.summary ?? null} />
      </Collapse>
    </li>
  );
}

function StepReports({ step, reports, summary }: { step: Step; reports: Report[]; summary: string | null }) {
  const { words, contentLang } = useStoryView();
  const { list, shown, more } = useMore<HTMLOListElement>({
    name: `step:${step.fact_id}`,
    total: reports.length,
    first: STEP_REPORTS_SHOWN,
    say: words.moreReports,
  });
  return (
    <div className="mt-3 rounded-tile bg-surface-2 px-4 pb-1 pt-3 ring-1 ring-inset ring-line-soft">
      {summary && (
        <p lang={contentLang} className="pb-2 text-[15px] leading-6 text-ink-2">
          {summary}
        </p>
      )}
      <ol ref={list} className={`divide-y divide-line-soft ${summary ? "border-t border-line-soft" : ""}`}>
        {reports.slice(0, shown).map((report) => (
          <ReportRow key={report.id} report={report} />
        ))}
      </ol>
      {more}
      {reports.length === shown && step.report_count > reports.length && (
        <p className="pb-2 text-[13px] leading-[18px] text-ink-4">{words.listed(reports.length, step.report_count)}</p>
      )}
    </div>
  );
}

/** One report: its title, who wrote it and when. `onToggle` adds a button that opens its summary in place. */
function ReportRow({ report, large = false, open = false, onToggle }: { report: Report; large?: boolean; open?: boolean; onToggle?: () => void }) {
  const { words, contentLang, to } = useStoryView();
  const marks = useMarks();
  return (
    <li data-glide={large ? report.id : undefined}>
      <div className="flex items-center gap-2">
        <IntentLink to={to(`/items/${report.id}`)} className={`group min-w-0 flex-1 ${large ? "py-3.5" : "py-[11px]"}`}>
          <span
            lang={contentLang}
            className={`block text-ink transition-colors group-hover:text-accent ${large ? "text-[17px] font-semibold leading-[25px]" : "text-[15px] font-medium leading-[22px]"}`}
          >
            {report.title}
          </span>
          <Byline name={outletName(report.publisher.name)} at={reportTime(report)} marks={marks(report)} />
        </IntentLink>
        {onToggle && (
          <button
            type="button"
            aria-expanded={open}
            aria-label={open ? words.hideSummary : words.showSummary}
            title={open ? words.hideSummary : words.showSummary}
            onClick={onToggle}
            className="press -mr-3 grid size-11 shrink-0 place-items-center rounded-full text-ink-4 hover:bg-bg-sunk hover:text-ink"
          >
            <Icon name="chevronDown" size={18} className={`turn ${open ? "rotate-180" : ""}`} />
          </button>
        )}
      </div>
      {onToggle && (
        <Collapse open={open}>
          <p lang={contentLang} className="max-w-[44em] pb-4 text-[15px] leading-6 text-ink-2">
            {report.summary}
          </p>
        </Collapse>
      )}
    </li>
  );
}

function Reports({ story, state, turn }: { story: Story; state: TimelineState; turn: (change: () => void) => void }) {
  const { words, day } = useStoryView();
  const [oldestFirst, setOldestFirst] = useEntryState("oldest-first", false);
  const [open, setOpen] = useEntryState<string[]>("open-reports", []);
  const official = officialReports(story),
    featured = story.reports.filter((report) => report.featured);
  const kept = { all: story.reports, official, featured }[state.filter].filter((report) => state.day === null || beijingDate(report.at) === state.day);
  const ordered = oldestFirst ? [...kept].reverse() : kept;
  const { list, shown, more } = useMore<HTMLOListElement>({
    name: `reports:${state.filter}:${state.day ?? ""}`,
    total: ordered.length,
    first: REPORTS_SHOWN,
    step: REPORTS_MORE,
    say: words.moreReports,
    className: "mt-1",
  });
  const partial = story.report_count > story.reports.length;
  const choices: Array<{ key: Filter; label: string }> = [
    { key: "all", label: (partial ? words.newest : words.all)(story.reports.length) },
    ...(official.length ? [{ key: "official" as const, label: words.official(official.length) }] : []),
    ...(featured.length ? [{ key: "featured" as const, label: words.featured(featured.length) }] : []),
  ];
  const everyDay = () => {
    turn(() => state.showReports({ filter: state.filter }));
    // The button that was pressed is gone: the keyboard goes on with the first report.
    list.current?.querySelector<HTMLElement>("a[href]")?.focus({ preventScroll: true });
  };
  return (
    <div>
      {partial && state.filter !== "official" && (
        <p className="num mb-3 text-[15px] leading-[22px] text-ink-3">{words.listed(story.reports.length, story.report_count)}</p>
      )}
      {/* One row, whatever is chosen: on a phone a day takes the room of some words that say themselves. */}
      <div className="flex items-center gap-2">
        {choices.length > 1 && (
          <Select
            label={words.filter}
            shown={choices.find((choice) => choice.key === state.filter)?.label}
            value={state.filter}
            onChange={({ currentTarget: { value } }) => turn(() => state.showReports({ filter: value as Filter, day: state.day }))}
          >
            {choices.map((choice) => (
              <option key={choice.key} value={choice.key}>
                {choice.label}
              </option>
            ))}
          </Select>
        )}
        {state.day && (
          <button
            type="button"
            aria-label={words.onlyDay(day(state.day)) + words.clearDay}
            onClick={everyDay}
            className="press num inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full bg-accent-soft pl-4 pr-3 text-[15px] font-semibold text-accent-ink"
          >
            <span className="sm:hidden">{day(state.day)}</span>
            <span className="max-sm:hidden">{words.onlyDay(day(state.day))}</span>
            <Icon name="close" size={15} />
          </button>
        )}
        <button
          type="button"
          onClick={() => turn(() => setOldestFirst(!oldestFirst))}
          className="ml-auto inline-flex min-h-11 min-w-11 shrink-0 items-center justify-end gap-1.5 text-[15px] text-ink-3 hover:text-ink"
        >
          <Icon name="sort" size={16} className={`turn ${oldestFirst ? "rotate-180" : ""}`} />
          <span className={state.day ? "max-sm:sr-only" : ""}>
            <Swap id={oldestFirst ? 1 : 0}>{oldestFirst ? words.oldestFirst : words.newestFirst}</Swap>
          </span>
        </button>
      </div>
      {kept.length === 0 && <p className="py-6 text-[15px] leading-6 text-ink-3">{words.noneMatch}</p>}
      <ol ref={list} className="divide-y divide-line-soft">
        {ordered.slice(0, shown).map((report) => (
          <ReportRow
            key={report.id}
            report={report}
            large
            open={open.includes(report.id)}
            onToggle={report.summary ? () => setOpen(open.includes(report.id) ? open.filter((id) => id !== report.id) : [...open, report.id]) : undefined}
          />
        ))}
      </ol>
      {more}
    </div>
  );
}
