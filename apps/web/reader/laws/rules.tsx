// One set of rules (TASK-1071): every rule as it stands, and as it stood on any day it changed. The row of days above
// the table is the table's control: dragging along it turns the rules under it to that day.
import type { LawListed, LawRuleState, LawStep } from "@amp/contracts/http/laws";
import { addDays } from "@amp/contracts/time";
import { type CSSProperties, memo, type ReactNode, useEffect, useEffectEvent, useMemo, useState } from "react";
import { useLocation } from "react-router";
import { useEntryState } from "../lib/entry-state.ts";
import { useReveal } from "../lib/reveal.ts";
import { Banner } from "../parts/banner.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { DayPicker } from "../parts/day-picker.tsx";
import { IntentLink } from "../parts/link.tsx";
import { nearestIn, useScrub } from "../parts/scrub.tsx";
import { Section } from "../parts/section.tsx";
import { lawPath, ruleAnchor } from "./address.ts";
import { Axis } from "./axis.tsx";
import { Row, useOpenRows } from "./blocks.tsx";
import { axisPlaces, dollars, generalDocuments, lapsedOn, localOn, placeOn, projectsOf, type RuleSet, ruleOn, standingOn } from "./model.ts";
import { Announced, Aside, DocumentLink, DocumentNames, Facts, INLINE_LINK, Lapsed, PageTitle, Quote, Wording } from "./parts.tsx";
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
type Jump = (id: string) => void;

/** A way to another part of this page. */
function InPage({ to, onJump, children }: { to: string; onJump: Jump; children: ReactNode }) {
  return (
    <a
      href={`#${to}`}
      onClick={(event) => {
        event.preventDefault();
        onJump(to);
      }}
      className={INLINE_LINK}
    >
      {children}
    </a>
  );
}

/** What the rules are about, and how much stands behind them. */
export function SetHeading({ set, parts, onJump, className = "", children }: Part & { parts: string[]; onJump: Jump; children: ReactNode }) {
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
          <InPage key="documents" to={SET_SECTION.path} onJump={onJump}>
            {words.documents(generalDocuments(set.documents).length)}
          </InPage>,
          projects > 0 && (
            <InPage key="projects" to={SET_SECTION.projects} onJump={onJump}>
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

interface RuleRowProps {
  rule: LawRuleState;
  on: string;
  urls: Map<string, string>;
  open: boolean;
  onToggle: () => void;
  /** The set's first day: every rule was new then, and none needs to say so. */
  began: string | undefined;
  /** Whether a change of wording is shown coming in: only once the reader has turned to another day. */
  turned: boolean;
}

const RuleRow = memo(
  function RuleRow({ rule, on, urls, open, onToggle, began, turned }: RuleRowProps) {
    const { words, english, contentLang, place, today } = useLawView();
    const { step, now, missing, lapsed, since, fresh, next } = ruleOn(rule, on, today);
    const was = fresh && since?.before_state === "earlier" ? since.before : null;
    const drafts = on >= today ? rule.proposed.filter(({ change }) => change !== "restated") : [];
    const local = localOn(rule.local, on);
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
          <span key={step ? step.on : missing} className={`block ${turned ? "law-turn" : ""}`}>
            {now !== null ? (
              <span className={`block text-[17px] font-semibold leading-[26px] ${lapsed ? "text-ink-4" : "text-ink"}`}>
                <Wording now={now} before={was} />
              </span>
            ) : (
              missing && (
                <span className="block text-[17px] leading-[26px] text-ink-4">
                  {words.missingRule[missing === "unseen" && on >= today ? "unseen_now" : missing]}
                </span>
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
  (a, b) => a.rule === b.rule && a.on === b.on && a.open === b.open && a.turned === b.turned,
);

/** The rules by group, as they stood on `day`; `onDay` settles on another. */
export function Rules({ set, day: chosenDay, onDay, onJump, className = "" }: Part & { day: string; onDay: (day: string) => void; onJump: Jump }) {
  const { words, english, date, dateBeside, today } = useLawView();
  const places = useMemo(() => axisPlaces(set.changed_on, today), [set, today]);
  const urls = useMemo(() => new Map(set.documents.map(({ id, url }) => [id, url])), [set]);
  const opened = useOpenRows("open-rules");
  const { hash } = useLocation();
  // Reached by a link to one rule: it stands open, and the page stands at it.
  const linked = set.groups.flatMap(({ rules }) => rules).find(({ id }) => hash === `#${ruleAnchor(id)}`)?.id;
  const reach = useEffectEvent((id: string) => {
    if (!opened.isOpen(id)) opened.toggle(id);
    onJump(ruleAnchor(id));
  });
  useEffect(() => {
    if (linked) reach(linked);
  }, [linked]);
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
  const fresh = set.groups.reduce((sum, { rules }) => sum + rules.filter((rule) => ruleOn(rule, on, today).fresh).length, 0);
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
  const hold = () => {
    setHeld(true);
    setTurned(true);
  };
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
            {places.length > 2 && <DayPicker label={words.pickDay} value={chosenDay} min={places[0]!.date} max={places.at(-1)!.date} onPick={settle} />}
          </div>
        )
      }
      lead
      className={className}
    >
      {places.length > 2 && (
        <div
          className="law-axis-bar"
          data-used={turned || on !== today ? "" : undefined}
          // A finger that comes down may be about to scroll: the table turns once it moves along the row, or lets go.
          onPointerDownCapture={(event) => event.pointerType === "mouse" && hold()}
          onPointerMoveCapture={(event) => event.buttons > 0 && !held && hold()}
          onPointerUpCapture={() => setHeld(false)}
          onPointerCancelCapture={() => setHeld(false)}
          onPointerLeave={() => setHeld(false)}
        >
          <Axis places={places} read={read} scrub={scrub} />
        </div>
      )}
      {set.groups.length > 3 && (
        <nav aria-label={words.groups} className="-mb-2 text-[15px] leading-[44px] text-ink-4 lg:mb-0 lg:mt-2 lg:leading-[30px]">
          <ul className="ev-facts">
            {set.groups.map(({ title, title_en }, i) => (
              <li key={title}>
                <InPage to={SET_SECTION.group(i)} onJump={onJump}>
                  {english ? title_en : title}
                </InPage>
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
                on={asked ?? on}
                urls={urls}
                open={opened.isOpen(rule.id)}
                onToggle={() => opened.toggle(rule.id)}
                began={set.changed_on[0]?.date}
                turned={turned}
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
  const [open, setOpen] = useEntryState("projects", false);
  const { list, revealFrom } = useReveal<HTMLUListElement>();
  const projects = projectsOf(set.documents);
  if (!projects.length) return null;
  const amounts = projects.map(({ project }) => project.amount_usd ?? 0),
    largest = Math.max(...amounts),
    sum = amounts.reduce((total, amount) => total + amount, 0);
  const rest = projects.length - PROJECTS_SHOWN;
  return (
    <Section
      id={SET_SECTION.projects}
      title={words.projects}
      note={<span className="num">{words.projectsSum(projects.length, sum ? dollars(sum, english) : null)}</span>}
      className={className}
    >
      <ul ref={list} className="mt-2">
        {(open ? projects : projects.slice(0, PROJECTS_SHOWN)).map(({ name, document, project }) => (
          <li key={name} className="law-item">
            <IntentLink to={to(lawPath(document.id))} className="law-project">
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
      {rest > 0 && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            if (!open) revealFrom(PROJECTS_SHOWN);
            setOpen(!open);
          }}
          className={`${TEXT_BUTTON} mt-1`}
        >
          {open ? words.fewer : words.moreProjects(rest)}
        </button>
      )}
    </Section>
  );
}

/** The set's documents as the path card takes them. */
export const setPath = (documents: readonly LawListed[]) =>
  generalDocuments(documents).map((document) => ({ document, date: document.published, status: document.status, comment_until: document.comment_until }));
