// The event page's sections (TASK-1043), each a raised card that says one thing. A section with nothing to say is left
// out, except where its absence is itself worth knowing: no original document yet, or no summary yet.
import { Fragment, type MouseEvent, type ReactNode } from "react";
import { beijingDate } from "@amp/contracts/time";
import { IntentLink } from "../feed/ui.tsx";
import { allPassed, daysBetween } from "../lib/dates.ts";
import { useEntryState } from "../lib/entry-state.ts";
import { BeadRow, StateDot } from "../parts/beads.tsx";
import { DatesAhead } from "../parts/dates.tsx";
import { Icon } from "../shell/icons.tsx";
import {
  type Change,
  laterEvent,
  type Moment,
  officialReports,
  outletName,
  outlets,
  type Report,
  reportedAt,
  reportTime,
  type Story,
  statedTime,
} from "./model.ts";
import { useStoryView } from "./view.tsx";

/** The page's anchors. The first four are the old page's, so links shared before still land on their section. */
export const SECTION = {
  overview: "event-overview",
  timeline: "event-storyline",
  reports: "event-reports",
  heat: "event-heat",
  changes: "event-changes",
  next: "event-next",
  summary: "event-summary",
  evidence: "event-evidence",
  outlets: "event-outlets",
  related: "event-related",
  background: "event-background",
} as const;

/** A quiet text button that shows more, or something else, in place. */
export const TEXT_BUTTON =
  "-my-1 inline-flex min-h-11 items-center gap-1 text-[15px] font-semibold text-accent transition-colors hover:text-accent-ink active:opacity-70";

/** `lead` sections are what the page is for; the others stand beside them on a wide screen, with a smaller heading. */
export function Section({
  id,
  title,
  note,
  end,
  lead = false,
  className = "",
  children,
}: {
  id: string;
  title: string;
  note?: ReactNode;
  end?: ReactNode;
  lead?: boolean;
  className?: string;
  children: ReactNode;
}) {
  // Focusable by the page alone: a jump to a section takes the keyboard with it (routes/story.tsx).
  return (
    <section
      id={id}
      tabIndex={-1}
      aria-labelledby={`${id}-title`}
      className={`scroll-mt-16 rounded-panel outline-none bg-surface px-[18px] shadow-[var(--shadow-card)] ${lead ? "py-5 lg:px-7 lg:py-6" : "py-[18px] lg:px-[22px] lg:py-5"} ${className}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h2 id={`${id}-title`} className={`font-bold ${lead ? "text-[22px] leading-7" : "text-[17px] leading-6"}`}>
          {title}
        </h2>
        {note && <p className="text-[13px] leading-[18px] text-ink-4">{note}</p>}
        {end}
      </div>
      {children}
    </section>
  );
}

/** "报道者 · 时间 · 官方": who wrote it, when, and what kind of source or choice it is. */
export function Byline({ name, at, marks = [] }: { name: string; at: Moment | null; marks?: string[] }) {
  const { moment } = useStoryView();
  return (
    <span className="mt-0.5 block text-[13px] leading-[18px] text-ink-4">
      {name}
      {at && (
        <>
          {" · "}
          <time dateTime={at.dateTime} className="num whitespace-nowrap">
            {moment(at)}
          </time>
        </>
      )}
      {marks.map((mark) => (
        <Fragment key={mark}>
          {" · "}
          <span className="font-semibold text-accent-ink">{mark}</span>
        </Fragment>
      ))}
    </span>
  );
}

export function useMarks() {
  const { words } = useStoryView();
  return (report: Report) => [...(report.publisher.first_party ? [words.officialMark] : []), ...(report.featured ? [words.featuredMark] : [])];
}

/** A line may also end at a space, a slash or a hyphen: a piece that has one is set as a block of its own to stay whole. */
function HeadlinePiece({ text }: { text: string }) {
  const word = text.trimEnd();
  if (!/[\s/-]/.test(word)) return text;
  return (
    <>
      <span className="inline-block max-w-full">{word}</span>
      {text.slice(word.length)}
    </>
  );
}

/**
 * What stands before where the event stands: "现在" while it goes on, and once it has gone quiet the day it came to that,
 * as its step below says; an event of one step stands where its last report left it.
 */
export function useStandsAt() {
  const { words, day } = useStoryView();
  return (story: Story) => {
    if (story.status !== "settled") return words.now;
    return day(story.developments.length > 1 ? story.developments[0]!.day : reportedAt(story.latest_at, story.reports).day);
  };
}

/** A bold word or two and a line of the event's own; the arrow after a line that leads somewhere never wraps on its own. */
function Told({ label, text, leads }: { label: string; text: string; leads: boolean }) {
  const { contentLang } = useStoryView();
  return (
    <>
      <b className="num mr-2 text-ink">{label}</b>{" "}
      <span lang={contentLang} className={leads ? "transition-colors group-hover:text-accent" : undefined}>
        {text}
        {leads && (
          <span className="whitespace-nowrap">
            {"\u2060"}
            <Icon name="chevronRight" size={17} className="ml-0.5 inline align-[-3px] text-ink-4" />
          </span>
        )}
      </span>
    </>
  );
}

const TOLD = "group block py-2 text-[17px] leading-7 text-ink-2 [text-wrap:pretty]";
/**
 * What it is, where it stands, and how much is behind it. `parts` is the title in the pieces a line may end between;
 * `onNow` opens the step that says where it stands, in the course of events below.
 */
export function StoryHeading({
  story,
  parts,
  onNow,
  className = "",
  children,
}: {
  story: Story;
  parts: string[];
  onNow: () => void;
  className?: string;
  children: ReactNode;
}) {
  const { words, contentLang, moment, today, to } = useStoryView();
  const standsAt = useStandsAt()(story);
  const updated = reportedAt(story.latest_at, story.reports);
  const quiet = story.status === "settled";
  const now = story.latest && story.latest !== story.title ? story.latest : null;
  const later = laterEvent(story);
  const open = (event: MouseEvent) => {
    event.preventDefault();
    onNow();
  };
  return (
    <header id={SECTION.overview} className={`max-w-[860px] scroll-mt-16 pb-2 pt-3 lg:pb-4 lg:pt-1 ${className}`}>
      <p className="num flex items-center gap-2 text-[13px] font-semibold leading-[18px] text-ink-3">
        <StateDot hollow={quiet} />
        {story.status === "settled" ? words.quietFor(Math.max(1, daysBetween(updated.day, today))) : words.status[story.status]}
      </p>
      <h1 lang={contentLang} className="ev-headline mb-1 mt-2.5 text-[34px] font-bold leading-[43px] text-ink">
        {parts.map((part, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one title never move.
          <Fragment key={i}>
            {i > 0 && <wbr />}
            <HeadlinePiece text={part} />
          </Fragment>
        ))}
      </h1>
      {now &&
        (story.developments.length > 1 ? (
          <a href={`#${SECTION.timeline}`} onClick={open} className={TOLD}>
            <Told label={standsAt} text={now} leads />
          </a>
        ) : (
          <p className={TOLD}>
            <Told label={standsAt} text={now} leads={false} />
          </p>
        ))}
      {later && (
        <IntentLink to={to(`/story/${later.id}`)} className={`${TOLD} ${now ? "-mt-2" : ""}`}>
          <Told label={words.later} text={later.title} leads />
        </IntentLink>
      )}
      <ul className="ev-facts mt-0.5 text-[13px] leading-5 text-ink-4">
        <li className="num">{words.reports(story.report_count)}</li>
        <li className="num">{words.outlets(story.source_count)}</li>
        <li className="num">
          {story.official_count > 0 ? (
            // A finger's width of target around a small line of text.
            <a
              href={`#${SECTION.evidence}`}
              className="relative font-semibold text-accent before:absolute before:-inset-x-1 before:-inset-y-3.5 hover:text-accent-ink"
            >
              {words.officials(story.official_count)}
            </a>
          ) : (
            words.officials(0)
          )}
        </li>
        {/* How long an event has been quiet stands above its name. */}
        {!quiet && (
          <li className="num">
            <time dateTime={updated.dateTime}>{words.updated(moment(updated))}</time>
          </li>
        )}
      </ul>
      {children}
    </header>
  );
}

/** Safari forgets what the parts of a table are once CSS lays them out as anything else, as a phone does with these. */
const PART = {
  table: { role: "table" },
  row: { role: "row" },
  column: { role: "columnheader", scope: "col" },
  name: { role: "rowheader", scope: "row" },
  cell: { role: "cell" },
} as const;

/** Where a change was stated: the day and the outlet, leading to the report. */
function StatedBy({ report, className = "" }: { report: Report; className?: string }) {
  const { day, to } = useStoryView();
  const at = reportTime(report);
  return (
    <IntentLink
      to={to(`/items/${report.id}`)}
      className={`relative inline-block text-[13px] leading-[22px] text-ink-4 transition-colors before:absolute before:-inset-x-2 before:-inset-y-[11px] hover:text-accent ${className}`}
    >
      <time dateTime={at.dateTime} className="num">
        {day(at.day)}
      </time>
      {" · "}
      {outletName(report.publisher.name)}
      <span className="whitespace-nowrap">
        {"\u2060"}
        <Icon name="chevronRight" size={14} className="ml-0.5 inline align-[-2px]" />
      </span>
    </IntentLink>
  );
}

/** Before and after, only where the reports state both: one change side by side, several as a table. Each names who said so and when. */
export function Changes({ changes, className }: { changes: Change[]; className?: string }) {
  const { words, contentLang } = useStoryView();
  const only = changes.length === 1 ? changes[0]! : null;
  if (!changes.length) return null;
  const box = "flex-1 rounded-tile px-4 py-3.5 ring-1 ring-inset";
  return (
    <Section id={SECTION.changes} title={words.changed} lead className={className}>
      {only ? (
        <>
          <p lang={contentLang} className="mt-3 text-[15px] leading-[22px] text-ink-3">
            {only.item}
          </p>
          <div className="mt-3 flex flex-col items-stretch gap-2 lg:flex-row lg:items-center lg:gap-3">
            <div className={`${box} self-stretch bg-surface-2 ring-line-soft`}>
              <p className="text-[13px] font-semibold leading-[18px] text-ink-3">{words.before}</p>
              <p lang={contentLang} className="mt-1 text-[17px] leading-[26px] text-ink-2">
                {only.before}
              </p>
            </div>
            <Icon name="arrowRight" size={20} className="shrink-0 rotate-90 self-center text-ink-4 lg:rotate-0" />
            <div className={`${box} self-stretch bg-accent-softer ring-[var(--gold-halo)]`}>
              <p className="text-[13px] font-semibold leading-[18px] text-accent-ink">{words.after}</p>
              <p lang={contentLang} className="mt-1 text-[17px] font-semibold leading-[26px] text-ink">
                {only.after}
              </p>
            </div>
          </div>
          {only.report && <StatedBy report={only.report} className="mt-3" />}
        </>
      ) : (
        <table {...PART.table} className="ev-changes mt-3 text-[15px] leading-[22px]">
          <thead className="text-[13px] leading-[18px] text-ink-3">
            <tr {...PART.row}>
              <th {...PART.column}>{words.item}</th>
              <th {...PART.column}>{words.before}</th>
              <th {...PART.column} className="text-accent-ink">
                {words.after}
              </th>
              <th {...PART.column}>{words.source}</th>
            </tr>
          </thead>
          <tbody>
            {changes.map((change) => (
              <tr {...PART.row} key={`${change.item}|${change.after}`}>
                <th {...PART.name} lang={contentLang} className="text-ink-2">
                  {change.item}
                </th>
                <td {...PART.cell} lang={contentLang} className="num text-ink-3">
                  {change.before}
                </td>
                <td {...PART.cell} lang={contentLang} data-after="" className="num font-semibold text-ink">
                  {change.after}
                </td>
                <td {...PART.cell} data-source="">
                  {change.report && <StatedBy report={change.report} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  );
}

/** What the reports say comes next. */
export function ComingUp({ story, className }: { story: Story; className?: string }) {
  const { words, today, locale, contentLang } = useStoryView();
  if (!story.next.length) return null;
  return (
    <Section id={SECTION.next} title={allPassed(story.next, today) ? words.planned : words.next} className={className}>
      <div className="mt-3">
        <DatesAhead next={story.next} today={today} locale={locale} lang={contentLang} />
      </div>
    </Section>
  );
}

/** The event in one passage, with whose words they are. */
export function Summary({ story, className }: { story: Story; className?: string }) {
  const { words, contentLang, moment } = useStoryView();
  const text = story.summary ?? story.excerpt?.text ?? null;
  const updated = story.summary_updated_at ? reportedAt(story.summary_updated_at, []) : null;
  const note =
    story.summary_kind === "digest" ? (
      <>
        {words.digestNote}
        {updated && (
          <>
            {" · "}
            <time dateTime={updated.dateTime} className="num whitespace-nowrap">
              {words.updated(moment(updated))}
            </time>
          </>
        )}
      </>
    ) : story.summary_kind === "stated" ? (
      words.statedNote
    ) : story.excerpt ? (
      words.excerptNote(outletName(story.excerpt.publisher_name))
    ) : null;
  return (
    <Section id={SECTION.summary} title={words.story} note={text ? note : null} lead className={className}>
      {text ? (
        <p lang={contentLang} className="mt-3.5 max-w-[44em] whitespace-pre-line text-[17px] leading-[30px] text-ink-2">
          {text}
        </p>
      ) : (
        <p className="mt-3 text-[15px] leading-6 text-ink-3">{words.noSummary}</p>
      )}
    </Section>
  );
}

/** Something the page has none of yet, said once and quietly. */
export function Calm({ title, children, hollow = false }: { title: string; children: ReactNode; hollow?: boolean }) {
  return (
    <div className="mt-3 flex items-start gap-3.5">
      <StateDot hollow={hollow} className="mt-2" />
      <p className="text-[15px] leading-[22px] text-ink-3">
        <b className="block leading-6 text-ink">{title}</b>
        {children}
      </p>
    </div>
  );
}

const OFFICIALS_SHOWN = 5;
/** The original documents, numbered; the rest open in the list of reports. */
export function Evidence({ story, onAll, className }: { story: Story; onAll: () => void; className?: string }) {
  const { words, contentLang, to } = useStoryView();
  const officials = officialReports(story);
  return (
    <Section id={SECTION.evidence} title={words.evidence} className={className}>
      {officials.length ? (
        <>
          <ol className="mt-1.5 divide-y divide-line-soft">
            {officials.slice(0, OFFICIALS_SHOWN).map((report, i) => (
              <li key={report.id}>
                <IntentLink to={to(`/items/${report.id}`)} className="group grid grid-cols-[22px_minmax(0,1fr)] gap-3 py-[11px]">
                  <span className="num grid size-[22px] place-items-center rounded-full text-[13px] font-bold leading-none text-accent ring-[1.5px] ring-inset ring-accent">
                    {i + 1}
                  </span>
                  <span>
                    <span lang={contentLang} className="block text-[15px] leading-[22px] text-ink transition-colors group-hover:text-accent">
                      {report.title}
                    </span>
                    <Byline name={outletName(report.publisher.name)} at={reportTime(report)} />
                  </span>
                </IntentLink>
              </li>
            ))}
          </ol>
          {officials.length > OFFICIALS_SHOWN && (
            <button type="button" onClick={onAll} className={TEXT_BUTTON}>
              {words.allOfficials(officials.length)} <Icon name="chevronRight" size={16} />
            </button>
          )}
        </>
      ) : (
        <Calm title={words.noOfficial} hollow>
          {words.noOfficialText}
        </Calm>
      )}
    </Section>
  );
}

const OUTLETS_SHOWN = 5;
/** A row holds at most this many beads on the narrowest card. */
const OUTLET_BEADS = 28;
/** Who is reporting it and how much, a bead a report; who was first and who was last. */
export function Outlets({ story, className }: { story: Story; className?: string }) {
  const { words, moment } = useStoryView();
  const [open, setOpen] = useEntryState("outlets", false);
  if (story.report_count < 2) return null;
  const all = outlets(story.reports),
    rest = all.slice(OUTLETS_SHOWN);
  const unit = Math.max(1, Math.ceil(all[0]!.count / OUTLET_BEADS));
  // The list keeps the newest hundred: past that, these are the outlets of those, and the first of them is not the first report.
  const whole = story.report_count === story.reports.length;
  const latest = story.reports[0]!,
    first = whole ? story.reports.at(-1)! : null;
  const note = [whole ? "" : words.ofRecent(story.reports.length), unit > 1 ? words.oneBead(unit) : ""].filter(Boolean).join(" · ");
  return (
    <Section id={SECTION.outlets} title={words.who} note={note || null} className={className}>
      <ol className="mt-2.5">
        {all.slice(0, OUTLETS_SHOWN).map(({ name, count }) => (
          <li key={name} className="py-[9px]">
            <span className="flex items-baseline justify-between gap-3 text-[15px] leading-[22px]">
              <span className="min-w-0 text-ink-2">{name}</span>
              <b className="num font-semibold text-ink">{count}</b>
            </span>
            <BeadRow n={Math.ceil(count / unit)} className="mt-[5px]" />
          </li>
        ))}
      </ol>
      {rest.length > 0 && (
        <>
          {open && (
            <ul className="flex flex-wrap gap-x-4 gap-y-1.5 pb-1 pt-2 text-[15px] leading-[22px] text-ink-2">
              {rest.map(({ name, count }) => (
                <li key={name}>
                  {name} <span className="num text-ink-4">{count}</span>
                </li>
              ))}
            </ul>
          )}
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={TEXT_BUTTON}>
            {open ? words.fewer : words.otherOutlets(rest.length)}
            <Icon name="chevronDown" size={16} className={`transition-transform ${open ? "rotate-180" : ""}`} />
          </button>
        </>
      )}
      <dl className="mt-1.5 grid grid-cols-[max-content_minmax(0,1fr)_max-content] gap-x-3 gap-y-1.5 border-t border-line-soft pt-3 text-[13px] leading-5">
        {([...(first ? [[words.earliest, first] as const] : []), [words.latest, latest]] as const).map(([label, report]) => (
          <div key={label} className="contents">
            <dt className="font-semibold text-ink-3">{label}</dt>
            <dd className="text-ink-2">{outletName(report.publisher.name)}</dd>
            <dd className="num text-ink-4">
              <time dateTime={reportTime(report).dateTime}>{moment(reportTime(report))}</time>
            </dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

export function Related({ story, className }: { story: Story; className?: string }) {
  const { words, contentLang, to, day } = useStoryView();
  if (!story.related.length) return null;
  return (
    <Section id={SECTION.related} title={words.related} className={className}>
      <ol className="mt-1.5 divide-y divide-line-soft">
        {story.related.map((other) => (
          <li key={other.id}>
            <IntentLink to={to(`/story/${other.id}`)} className="group block py-[11px]">
              <span lang={contentLang} className="block text-[15px] leading-[22px] text-ink transition-colors group-hover:text-accent">
                {other.title}
              </span>
              {other.latest_at && (
                <span className="num mt-0.5 block text-[13px] leading-[18px] text-ink-4">{words.updated(day(beijingDate(other.latest_at)))}</span>
              )}
            </IntentLink>
          </li>
        ))}
      </ol>
    </Section>
  );
}

const BACKGROUND_SHOWN = 3;
/** Earlier reports of the same matter, confirmed as its background, each with the original to check. */
export function Background({ story, className }: { story: Story; className?: string }) {
  const { words, contentLang, to, day } = useStoryView();
  const [open, setOpen] = useEntryState("background", false);
  if (!story.background.length) return null;
  const more = story.background.length - BACKGROUND_SHOWN;
  return (
    <Section id={SECTION.background} title={words.background} lead className={className}>
      <ol className="mt-2 divide-y divide-line-soft">
        {(open ? story.background : story.background.slice(0, BACKGROUND_SHOWN)).map((entry) => {
          const at = statedTime(entry.published_time);
          return (
            <li key={entry.id} className="py-3.5">
              <p className="text-[13px] leading-[18px] text-ink-4">
                {words.backgroundRelation[entry.relation]} · {at ? <time dateTime={at.dateTime}>{words.reportedOn(day(at.day))}</time> : words.undated} ·{" "}
                {outletName(entry.publisher_name)}
              </p>
              <IntentLink
                to={to(`/items/${entry.id}`)}
                className="-mt-3 block pb-1 pt-3.5 text-[17px] font-semibold leading-[26px] text-ink transition-colors hover:text-accent"
              >
                <span lang={contentLang}>{entry.title}</span>
              </IntentLink>
              {entry.summary && (
                <p lang={contentLang} className="mt-1 line-clamp-2 text-[15px] leading-6 text-ink-3">
                  {entry.summary}
                </p>
              )}
              <a href={entry.original_url} target="_blank" rel="noopener noreferrer" className={TEXT_BUTTON}>
                {words.original} <Icon name="external" size={15} />
              </a>
            </li>
          );
        })}
      </ol>
      {more > 0 && (
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={TEXT_BUTTON}>
          {open ? words.fewer : words.moreBackground(more)}
          <Icon name="chevronDown" size={16} className={`transition-transform ${open ? "rotate-180" : ""}`} />
        </button>
      )}
    </Section>
  );
}
