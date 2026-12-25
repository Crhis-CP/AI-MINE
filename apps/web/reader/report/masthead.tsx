// The head of an issue, set as a paper's: the nameplate, and beside it the box with its number, its date in dots and the
// month (or year) it belongs to; under them its figures.
import type { ReportDetail, ReportKind, ReportNavigationEntry } from "@amp/contracts/site";
import type { PointerEvent, ReactNode } from "react";
import { Wordmark } from "../../shared/Logo.tsx";
import { Link } from "../parts/link.tsx";
import { Glide } from "../parts/motion.tsx";
import { type Shared, ShareButton, ShareMenu } from "../parts/share.tsx";
import { Icon } from "../shell/icons.tsx";
import { dateLine, dateMark, issueNumber, metricItems, periodGrid, reportPath } from "./dates.ts";
import { Nameplate } from "./Nameplate.tsx";
import { useReport } from "./view.ts";

/** `figures` is false where the issue has none to show. */
export function Masthead({ report, index, shared, figures }: { report: ReportDetail; index: ReportNavigationEntry[]; shared: Shared; figures: boolean }) {
  const { locale, english, words } = useReport();
  const { kind, key } = report;
  const issue = issueNumber(index, key);
  const mark = dateMark(kind, key, english);
  const date = dateLine(kind, key, english);
  return (
    <header className="pt-2 lg:pt-0">
      {/* On a phone the box below has the date. */}
      <div className="flex min-h-11 items-center gap-4 text-[13px] leading-[18px] text-ink-4">
        <span className="num hidden @[640px]:inline">{date}</span>
        <span className="mx-auto hidden @[760px]:inline">{words.motto[kind]}</span>
        <span className="mr-auto @[640px]:ml-auto @[640px]:mr-0 @[760px]:ml-0">{words.edition[kind]}</span>
        <ShareButton {...shared} className="press -mr-2 inline-flex min-h-11 items-center gap-1.5 rounded-full px-2 text-[15px] text-ink-2 lg:hidden">
          {(label) => (
            <>
              <Icon name="share" size={17} /> {label}
            </>
          )}
        </ShareButton>
        <div className="-mr-2 hidden lg:block">
          <ShareMenu small {...shared} />
        </div>
      </div>
      <div className="flex items-stretch justify-between gap-4 pb-6 pt-3 @[880px]:gap-10 @[880px]:pb-8 @[880px]:pt-5">
        <div className="flex min-w-0 flex-col justify-center">
          <h1 id="report-start">
            <span className="sr-only">
              {words.name[kind]} · {date}
            </span>
            {/* Where there is less room than it is wide, it scales down to its column instead of running under the box. */}
            <Nameplate which={kind} locale={locale} className="block h-[54px] w-auto max-w-full @[520px]:h-[74px] @[880px]:h-[98px] @[1040px]:h-[112px]" />
          </h1>
          {/* The site's mark under the nameplate, as a paper prints its publisher (DEC-78 logo). */}
          <div className="mt-3 @[880px]:mt-4">
            <Wordmark size={14} />
          </div>
        </div>
        <div className="well flex shrink-0 items-stretch rounded-panel text-[13px] leading-[18px] text-ink-4">
          <div className="flex w-[118px] flex-col items-center justify-center px-2 py-3 text-center @[880px]:w-[150px] @[880px]:py-4">
            {issue && <span className="num">{words.issue(issue)}</span>}
            <DotFigure>{mark.figure}</DotFigure>
            <span className="num text-ink-2">{mark.top}</span>
            <span className="num">{mark.bottom}</span>
          </div>
          <Period kind={kind} current={key} index={index} />
        </div>
      </div>
      {figures ? (
        <div className="flex flex-wrap items-baseline gap-x-8 gap-y-1.5 border-y border-line-strong py-3 text-[13px] leading-[18px] text-ink-4">
          {metricItems(report.metrics, english).map((metric) => (
            <span key={metric.key} className="inline-flex items-baseline gap-1.5 whitespace-nowrap">
              <span className="num text-[22px] font-bold leading-7 text-ink">{metric.value}</span>
              {metric.unit}
            </span>
          ))}
          <span className="num ml-auto whitespace-nowrap">{words.readIn(report.readingMinutes)}</span>
        </div>
      ) : (
        <div aria-hidden="true" className="border-t border-line-strong" />
      )}
    </header>
  );
}

/** A screen of dots, every other row half a step along, cut out of whatever it is laid on; drawn by the style sheet, so it needs no script. */
const screen = (radius: number, ink = "#000") => {
  const dot = `radial-gradient(circle, ${ink} ${radius - 0.25}px, transparent ${radius + 0.25}px)`;
  return `${dot} 0 0 / 3px 5px, ${dot} 1.5px 2.5px / 3px 5px`;
};
const cut = (mask: string) => ({ mask, WebkitMask: mask });
const DOTS = cut(screen(1.3));

/** The date as a signal board shows it: large dots over a field of small ones, which light up round the pointer. */
function DotFigure({ children }: { children: ReactNode }) {
  const follow = (event: PointerEvent<HTMLElement>) => {
    const { left, top } = event.currentTarget.getBoundingClientRect();
    event.currentTarget.style.setProperty("--at", `${event.clientX - left}px ${event.clientY - top}px`);
  };
  return (
    <span onPointerMove={follow} className="group/dots relative my-1 inline-block px-[9px] py-[5px]">
      <span aria-hidden="true" className="absolute inset-0" style={{ background: screen(0.4, "var(--line-strong)") }} />
      <span
        aria-hidden="true"
        className="absolute inset-0 opacity-0 transition-opacity group-hover/dots:opacity-60"
        style={cut("radial-gradient(circle 34px at var(--at, 50% 50%), #000, transparent)")}
      >
        <span className="absolute inset-0 bg-accent" style={DOTS} />
      </span>
      <span className="num relative block whitespace-nowrap text-[44px] font-black leading-none tracking-[-0.04em] text-ink @[880px]:text-[64px]">
        <span className="opacity-15">{children}</span>
        <span aria-hidden="true" className="absolute inset-0" style={DOTS}>
          {children}
        </span>
      </span>
    </span>
  );
}

const DOT = { current: "size-2.5 bg-accent", issue: "turn size-[7px] bg-ink group-hover/day:scale-[1.4]", none: "size-[3px] bg-line-strong", pad: "" };

/**
 * The issues of this one's month (weeks and months: of its year), a dot each, which leads there. The archive says the same
 * in words, so a keyboard and a screen reader are not led through it.
 */
function Period({ kind, current, index }: { kind: ReportKind; current: string; index: ReportNavigationEntry[] }) {
  const { english, to } = useReport();
  const { title, note, columns, heads, cells } = periodGrid(kind, current, index, english);
  const grid = { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` };
  return (
    <div className="hidden w-[176px] border-l border-line px-4 py-4 @[760px]:block @[880px]:w-[210px]">
      <p className="flex items-baseline justify-between">
        <span className="font-semibold text-ink-2">{title}</span>
        <span className="num">{note}</span>
      </p>
      <div aria-hidden="true">
        {heads && (
          <div className="mt-2 grid text-center" style={grid}>
            {heads.map((head) => (
              <span key={head}>{head}</span>
            ))}
          </div>
        )}
        <div data-glide-track="" className="wipe-in relative mt-1 grid" style={grid}>
          {cells.map(({ key, label, state }, i) => {
            const dot = `rounded-full ${DOT[state]}`;
            const cell = "relative grid h-5 place-items-center";
            return state === "issue" ? (
              <Link key={label} to={to(reportPath(kind, key!))} tabIndex={-1} title={label} className={`${cell} group/day`}>
                <span className={dot} />
              </Link>
            ) : (
              <span key={label || i} title={label} className={cell}>
                {state === "current" && <Glide id="issue-dot" className="inset-0 m-auto size-[18px] rounded-full ring-1 ring-accent/40" />}
                <span className={dot} />
              </span>
            );
          })}
        </div>
      </div>
    </div>
  );
}
