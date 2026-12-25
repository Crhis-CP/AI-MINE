// One set of rules (TASK-1071): every rule as it stands, and as it stood on any day it changed. The row of days above
// the table is the table's control: dragging along it turns the rules under it to that day.
import type { LawListed, LawRuleState, LawStep } from "@amp/contracts/http/laws";
import { addDays } from "@amp/contracts/time";
import { type CSSProperties, memo, type ReactNode, useDeferredValue, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router";
import { jumpTo } from "../lib/scroll.ts";
import { Banner } from "../parts/banner.tsx";
import { DayPicker } from "../parts/day-picker.tsx";
import { Facts } from "../parts/facts.tsx";
import { IntentLink } from "../parts/link.tsx";
import { useMore } from "../parts/more.tsx";
import { nearestIn, useScrub } from "../parts/scrub.tsx";
import { Section } from "../parts/section.tsx";
import { lawPath, ruleAnchor } from "./address.ts";
import { Axis } from "./axis.tsx";
import { Row, useOpenRows } from "./blocks.tsx";
import { axisPlaces, dollars, generalDocuments, lapsedOn, localOn, placeOn, projectsOf, type RuleOn, type RuleSet, ruleOn, standingOn } from "./model.ts";
import { Announced, Aside, DocumentLink, DocumentNames, INLINE_LINK, Lapsed, PageTitle, Quote, Wording } from "./parts.tsx";
import { useLawView } from "./view.tsx";

/** The page's anchors; a group of rules has its own, for the phone's list of what is on the page. */
export const SET_SECTION = {
  overview: "set-overview",
  next: "set-next",
  rules: "set-rules",
  group: (i: number) => `set-group-${i + 1}`,
  projects: "set-projects",
  path: "set-path",
} as const;

interface Part {
  set: RuleSet;
  className?: string;
}

/** A way to another part of this page. */
function InPage({ to, children }: { to: string; children: ReactNode }) {
  return (
    <a
      href={`#${to}`}
      onClick={(event) => {
        event.preventDefault();
        jumpTo(to);
      }}
      className={INLINE_LINK}
    >
      {children}
    </a>
  );
}

/** What the rules are about, and how much stands behind them. */
export function SetHeading({ set, parts, className = "", children }: Part & { parts: string[]; children: ReactNode }) {
  const { words, english, contentLang, day, place, today } = useLawView();
  const projects = projectsOf(set.documents).length;
  const drafts = set.documents.filter(({ status }) => status === "consultation").length;
  const last = set.changed_on.findLast(({ date }) => date <= today)?.date;
  return (
    <header id={SET_SECTION.overview} className={`max-w-[860px] scroll-mt-16 pb-2 pt-3 lg:pb-4 lg:pt-1 ${className}`}>
      <p className="text-[13px] font-semibold leading-[18px] text-ink-3">
        {place(set.set.place)} · {words.aSet}
      </p>
      <PageTitle parts={parts} lang={english ? "en" : undefined} />
      <p lang={contentLang} className="py-2 text-[17px] leading-7 text-ink-2">
        {set.set.summary}
      </p>
      <Facts
        className="mt-1"
        facts={[
          <InPage key="documents" to={SET_SECTION.path}>
            {words.documents(generalDocuments(set.documents).length)}
          </InPage>,
          projects > 0 && (
            <InPage key="projects" to={SET_SECTION.projects}>
              {words.approved(projects)}
            </InPage>
          ),
          drafts > 0 && words.consulting(drafts),
          last && words.lastChanged(day(last)),
          words.checked,
          words.contentNoteShort,
        ]}
      />
      {children}
    </header>
  );
}

/** New documents that change these rules, which the table under it does not tell yet. */
export function SetNews({ set, className = "" }: Part) {
  const { words } = useLawView();
  const news = set.documents.filter(({ basis }) => basis !== "register");
  if (!news.length) return null;
  return (
    <Banner className={`!mb-0 ${className}`}>
      <span>
        {words.notWorkedIn}
        <DocumentNames documents={news.map((document) => ({ document }))} />
      </span>
    </Banner>
  );
}

/** The official words behind a rule, and every wording it has had. */
function RuleProof({ rule, step, urls, today }: { rule: LawRuleState; step: LawStep | null; urls: Map<string, string>; today: string }) {
  const { words, contentLang, date, place } = useLawView();
  const { about, steps, proposed, local } = rule;
  const quoted = (of: LawStep) => <Quote {...of} url={urls.get(of.document.id) ?? null} />;
  return (
    <>
      {about && (
        <p lang={contentLang} className="text-[15px] leading-6 text-ink-2">
          {about}
        </p>
      )}
      {step?.note && (
        <p lang={contentLang} className="text-[15px] leading-6 text-ink-2">
          {step.note}
        </p>
      )}
      {step && quoted(step)}
      {steps.length > 0 && (
        <ol className="law-path">
          {[...steps].reverse().map((each, i) => (
            <li
              key={`${each.on}|${each.document.id}`}
              data-this={each === step ? "" : undefined}
              data-standing={each.on > today ? "coming" : each === step && !lapsedOn(each.until, today) ? "now" : "over"}
            >
              <ul className="ev-facts num text-[13px] leading-[18px] text-ink-4">
                <li>
                  <time dateTime={each.on}>{date(each.on)}</time>
                </li>
                <li>
                  <DocumentLink document={each.document} className={INLINE_LINK} />
                </li>
              </ul>
              {/* The first we have says how it read: there is nothing before it to be the same as. */}
              {each.change === "restated" && i < steps.length - 1 ? (
                <p className="mt-0.5 text-[15px] leading-[22px] text-ink-4">{words.restatedStep}</p>
              ) : (
                <p lang={contentLang} className={`mt-0.5 text-[15px] leading-[22px] ${each === step ? "text-ink" : "text-ink-3"}`}>
                  {each.now ?? words.missingRule.removed}
                </p>
              )}
            </li>
          ))}
        </ol>
      )}
      {proposed.map((draft) => (
        <div key={draft.document.id} className="flex flex-col gap-1.5">
          <p className="text-[13px] leading-[18px] text-ink-4">
            <span className="law-dot mr-2 inline-block" data-standing="coming" aria-hidden="true" />
            <DocumentLink document={draft.document} className={INLINE_LINK} />
            {draft.change === "restated" && ` · ${words.proposedSame}`}
          </p>
          {quoted(draft)}
        </div>
      ))}
      {local.map((own) => (
        <div key={`${own.place.code}|${own.document.id}`} className="flex flex-col gap-1.5">
          <p className="text-[13px] leading-[18px] text-ink-4">
            {place({ ...own.place, parent: null })} · <DocumentLink document={own.document} className={INLINE_LINK} />
          </p>
          {quoted(own)}
        </div>
      ))}
    </>
  );
}

/** What the table shows of a rule on the day it is turned to. `key` is another only where that is. */
interface Shown extends RuleOn {
  key: string;
  /** From today on: what is proposed stands with the rule. */
  ahead: boolean;
  local: LawRuleState["local"];
}
function shownOn(rule: LawRuleState, on: string, today: string): Shown {
  const state = ruleOn(rule, on, today),
    ahead = on >= today,
    local = localOn(rule.local, on);
  const { step, missing, lapsed, since, fresh, next } = state;
  const key = [step?.on, missing, lapsed, fresh && since?.on, next?.on, ahead, ...local.map((own) => `${own.place.code}|${own.on}`)].join(" ");
  return { ...state, key, ahead, local };
}

interface RuleRowProps {
  rule: LawRuleState;
  shown: Shown;
  urls: Map<string, string>;
  open: boolean;
  onToggle: () => void;
  /** The set's first day: every rule was new then, and none needs to say so. */
  began: string | undefined;
}

const RuleRow = memo(
  function RuleRow({ rule, shown, urls, open, onToggle, began }: RuleRowProps) {
    const { words, english, contentLang, place, today } = useLawView();
    const { step, now, missing, lapsed, since, fresh, next, ahead, local } = shown;
    const was = fresh && since?.before_state === "earlier" ? since.before : null;
    const drafts = ahead ? rule.proposed.filter(({ change }) => change !== "restated") : [];
    // The wording of another day comes in where it differs; what the page opened with stands there.
    const wording = step?.on ?? missing;
    const [turned, setTurned] = useState({ wording, times: 0 });
    if (turned.wording !== wording) setTurned({ wording, times: turned.times + 1 });
    return (
      <Row
        anchor={ruleAnchor(rule.id)}
        open={open}
        onToggle={onToggle}
        form="sourced"
        fresh={fresh}
        proof={<RuleProof rule={rule} step={step} urls={urls} today={today} />}
      >
        <span lang={contentLang} className="text-[15px] leading-6 text-ink-3">
          {rule.item}
        </span>
        <span>
          <span key={turned.times} className={`block ${turned.times ? "fade-in" : ""}`}>
            {now !== null ? (
              <span className={`block text-[17px] font-semibold leading-[26px] ${lapsed ? "text-ink-4" : "text-ink"}`}>
                <Wording now={now} before={was} />
              </span>
            ) : (
              missing && (
                <span className="block text-[17px] leading-[26px] text-ink-4">{words.missingRule[missing === "unseen" && ahead ? "unseen_now" : missing]}</span>
              )
            )}
            {lapsed && <Lapsed on={lapsed} />}
            {was && <Aside word={words.was}>{was}</Aside>}
            {fresh && since?.before_state === "none" && since.on !== began && (
              <span className="mt-1 block text-[15px] leading-6 text-ink-4">{words.change.new}</span>
            )}
          </span>
          {next && <Announced next={next} />}
          {drafts.map((draft) => (
            <Aside key={draft.document.id} word={draft.before_state === "none" ? words.proposedAs : words.proposedTo} coming>
              {draft.now ?? words.missingRule.removed}
            </Aside>
          ))}
          {local.map((own) => (
            <Aside key={`${own.place.code}|${own.document.id}`} word={place({ ...own.place, parent: null })}>
              {own.now}
            </Aside>
          ))}
        </span>
        <span lang={contentLang} className="text-[13px] leading-[18px] text-ink-4 max-lg:mt-1 lg:text-[15px] lg:leading-6 lg:text-ink-3">
          {step && (
            <>
              {step.document.label}
              {step.clause && (
                <span className="lg:block lg:text-[13px] lg:leading-[18px] lg:text-ink-4">
                  <span className="lg:hidden"> · </span>
                  {step.clause}
                </span>
              )}
              {/* The document it now stands in may only repeat it: what changed it is another. */}
              {fresh && since && since.document.id !== step.document.id && (
                <span lang={english ? "en" : undefined} className="block text-[13px] leading-[18px]">
                  {words.changedBy(since.document.label)}
                </span>
              )}
              {step.document.original_changed && (
                <span lang={english ? "en" : undefined} className="block text-[13px] leading-[18px]">
                  {words.rechecking}
                </span>
              )}
            </>
          )}
        </span>
      </Row>
    );
  },
  (a, b) => a.rule === b.rule && a.shown.key === b.shown.key && a.open === b.open,
);

/** The rules by group, as they stood on `day`; `onDay` settles on another. */
export function Rules({ set, day: chosenDay, onDay, className = "" }: Part & { day: string; onDay: (day: string) => void }) {
  const { words, english, date, dateBeside, today } = useLawView();
  const places = useMemo(() => axisPlaces(set.changed_on, today), [set, today]);
  const urls = useMemo(() => new Map(set.documents.map(({ id, url }) => [id, url])), [set]);
  const opened = useOpenRows("open-rules");
  const { hash } = useLocation();
  // Reached by a link to one rule: it stands open, and the page stands at it.
  const linked = set.groups.flatMap(({ rules }) => rules).find(({ id }) => hash === `#${ruleAnchor(id)}`)?.id;
  const reach = useEffectEvent((id: string) => {
    if (!opened.isOpen(id)) opened.toggle(id);
    jumpTo(ruleAnchor(id));
  });
  useEffect(() => {
    if (linked) reach(linked);
  }, [linked]);
  /** Once the reader has turned the table, its days stay in sight on a phone too. */
  const [turned, setTurned] = useState(false);
  // A mouse passing over the row only reads out its days; pressing or dragging turns the table.
  const [held, setHeld] = useState(false);
  const chosen = Math.max(0, placeOn(places, chosenDay));
  const settle = (next: string) => {
    setTurned(true);
    onDay(next);
  };
  const scrub = useScrub({
    count: places.length,
    nearest: nearestIn(places.map(({ x }) => x)),
    rest: chosen,
    onPick: (i) => settle(places[i]!.date),
    keysPick: true,
  });
  const read = held ? scrub.now : chosen;
  const on = places[read]!.date,
    // A day of the reader's own, between two of the row: the rules are read as of that day all the same.
    asked = read === chosen && chosenDay > on ? chosenDay : null,
    standing = asked && standingOn(set.groups, asked, today);
  const shown = useMemo(() => {
    const day = asked ?? on;
    return { day, rules: new Map(set.groups.flatMap(({ rules }) => rules.map((rule) => [rule.id, shownOn(rule, day, today)]))) };
  }, [set, asked, on, today]);
  // The bead and the heading go with the hand; the rules follow as fast as the device can draw them.
  const drawn = useDeferredValue(shown);
  const fresh = asked ? 0 : [...shown.rules.values()].filter((rule) => rule.fresh).length;
  // How long they stood: to the day before the next change, or to this day.
  const following = places[read + 1],
    until = following?.rules ? dateBeside(addDays(following.date, -1), on) : null;
  const stood = standing
    ? standing.to
      ? words.sameFrom(date(standing.from), dateBeside(standing.to, standing.from))
      : words.sameSince(date(standing.from))
    : on === today
      ? fresh > 0 && words.freshNow(fresh)
      : [
          read === 0 ? words.laidDownThen(fresh) : on > today ? words.changeThen(fresh) : words.changedThen(fresh),
          on < today && (until ? words.heldUntil(until) : words.heldSince),
        ]
          .filter(Boolean)
          .join(" · ");
  const pick = (next: string) => {
    kept.current = null;
    settle(next);
  };
  const hold = () => {
    setHeld(true);
    setTurned(true);
  };
  const from = useRef({ x: 0, y: 0 });
  // Read far into the table, the rule at the top of the screen stays there while the ones above it change their length.
  const bar = useRef<HTMLDivElement>(null);
  const kept = useRef<{ row: Element; top: number } | null>(null);
  const keep = () => {
    const { bottom } = bar.current!.getBoundingClientRect();
    const rows = bar.current!.parentElement!.querySelectorAll(".law-item[id]");
    const row = [...rows].find((each) => each.getBoundingClientRect().bottom > bottom);
    kept.current = row && row !== rows[0] ? { row, top: row.getBoundingClientRect().top } : null;
  };
  // Only a turn of the day moves the page, not the same rules read again; let go of, the row has done its part.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each time the rules are drawn for another day.
  useLayoutEffect(() => {
    const moved = kept.current ? kept.current.row.getBoundingClientRect().top - kept.current.top : 0;
    if (moved) window.scrollBy({ top: moved, behavior: "instant" });
    if (!held && drawn.day === shown.day) kept.current = null;
  }, [drawn.day, held]);
  return (
    <Section
      id={SET_SECTION.rules}
      title={asked ? words.rulesOn(date(asked)) : on === today ? words.rulesNow : words.rulesFrom(date(on))}
      end={
        // On a phone it has a line of its own, also with nothing to say: the days must not move under the finger.
        (stood || places.length > 2) && (
          <div className="flex basis-full items-center justify-between gap-3 lg:basis-auto">
            <p className="num flex min-h-[22px] items-center gap-2 text-[15px] leading-[22px] text-ink-3">
              {stood && !asked && <span className="law-dot" aria-hidden="true" />}
              {stood}
            </p>
            {places.length > 2 && <DayPicker label={words.pickDay} value={chosenDay} min={places[0]!.date} max={places.at(-1)!.date} onPick={pick} />}
          </div>
        )
      }
      lead
      className={className}
    >
      {places.length > 2 && (
        <div
          ref={bar}
          className="law-axis-bar"
          data-used={turned || on !== today ? "" : undefined}
          // A finger that comes down may be about to scroll: the table turns once it moves along the row, or lets go.
          onPointerDownCapture={({ pointerType, clientX: x, clientY: y }) => {
            from.current = { x, y };
            keep();
            if (pointerType === "mouse") hold();
          }}
          onPointerMoveCapture={({ buttons, clientX, clientY }) => {
            if (buttons > 0 && !held && Math.abs(clientX - from.current.x) > Math.abs(clientY - from.current.y)) hold();
          }}
          onKeyDownCapture={keep}
          // After the row has said which day it was let go on, so that the two are one step.
          onPointerUp={() => setHeld(false)}
          onPointerCancelCapture={() => setHeld(false)}
          onPointerLeave={() => setHeld(false)}
        >
          <Axis places={places} chosen={chosen} read={read} scrub={scrub} />
        </div>
      )}
      {set.groups.length > 3 && (
        <nav aria-label={words.groups} className="-mb-2 text-[15px] leading-[44px] text-ink-4 lg:mb-0 lg:mt-2 lg:leading-[30px]">
          <ul className="ev-facts">
            {set.groups.map(({ title, title_en }, i) => (
              <li key={title}>
                <InPage to={SET_SECTION.group(i)}>{english ? title_en : title}</InPage>
              </li>
            ))}
          </ul>
        </nav>
      )}
      <div className="law-item mt-4 hidden text-[13px] font-semibold leading-[18px] text-ink-3 lg:block" aria-hidden="true">
        <div className="law-row !py-0" data-form="sourced">
          <span>{words.rule}</span>
          <span>{words.says}</span>
          <span>{words.basis}</span>
        </div>
      </div>
      {set.groups.map(({ title, title_en, rules }, i) => (
        <section
          key={title}
          aria-labelledby={`${SET_SECTION.group(i)}-title`}
          id={SET_SECTION.group(i)}
          tabIndex={-1}
          className="scroll-mt-32 pt-5 outline-none"
        >
          <h3 id={`${SET_SECTION.group(i)}-title`} className="text-[17px] font-bold leading-6">
            {english ? title_en : title}
          </h3>
          <ul className="mt-1">
            {rules.map((rule) => (
              <RuleRow
                key={rule.id}
                rule={rule}
                shown={drawn.rules.get(rule.id)!}
                urls={urls}
                open={opened.isOpen(rule.id)}
                onToggle={() => opened.toggle(rule.id)}
                began={set.changed_on[0]?.date}
              />
            ))}
          </ul>
        </section>
      ))}
    </Section>
  );
}

const PROJECTS_SHOWN = 5;
/** Whom the rules have let in, a bead as large as the investment each. */
export function Projects({ set, className }: Part) {
  const { words, english, contentLang, place, to } = useLawView();
  const projects = projectsOf(set.documents);
  const { list, shown, more } = useMore<HTMLUListElement>({
    name: "projects",
    total: projects.length,
    first: PROJECTS_SHOWN,
    say: words.moreProjects,
    className: "mt-1",
  });
  if (!projects.length) return null;
  const amounts = projects.map(({ project }) => project.amount_usd ?? 0),
    largest = Math.max(...amounts),
    sum = amounts.reduce((total, amount) => total + amount, 0);
  return (
    <Section
      id={SET_SECTION.projects}
      title={words.projects}
      note={<span className="num">{words.projectsSum(projects.length, sum ? dollars(sum, english) : null)}</span>}
      className={className}
    >
      <ul ref={list} className="mt-2">
        {projects.slice(0, shown).map(({ name, document, project }) => (
          <li key={name} className="law-item">
            <IntentLink to={to(lawPath(document.id))} className="law-project press-row">
              <span className="grid place-items-center" aria-hidden="true">
                <i
                  style={{ "--d": Math.max(6, 40 * Math.sqrt((project.amount_usd ?? 0) / (largest || 1))).toFixed(1) } as CSSProperties}
                  data-none={project.amount_usd ? undefined : ""}
                />
              </span>
              <span className="min-w-0">
                <span lang={contentLang} className="block text-[15px] font-semibold leading-[22px] text-ink">
                  {name}
                </span>
                <span className="block text-[13px] leading-[18px] text-ink-4">
                  {place({ ...project.place, parent: null })}
                  {project.minerals.length > 0 && (
                    <>
                      {" · "}
                      <span lang={contentLang}>{project.minerals.join("、")}</span>
                    </>
                  )}
                </span>
              </span>
              <span className={`num whitespace-nowrap text-right text-[15px] leading-[22px] ${project.amount_usd ? "font-semibold text-ink" : "text-ink-4"}`}>
                {project.amount_usd ? dollars(project.amount_usd, english) : words.noAmount}
              </span>
            </IntentLink>
          </li>
        ))}
      </ul>
      {more}
    </Section>
  );
}

/** The set's documents as the path card takes them. */
export const setPath = (documents: readonly LawListed[]) =>
  generalDocuments(documents).map((document) => ({ document, date: document.published, status: document.status, comment_until: document.comment_until }));
