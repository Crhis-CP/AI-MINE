// One document's sections (TASK-1071): what it changed, who must do what and by when, which rules it belongs to and how
// it came about, each line with the official words behind it. A section with nothing to say is left out; what we could
// not get or have not settled is said where the reader would look for it.
import type { LawChange, LawDocumentRef, LawDuty, LawRelation } from "@amp/contracts/http/laws";
import type { ReactNode } from "react";
import { Collapse, IntentLink } from "../feed/ui.tsx";
import { daysBetween } from "../lib/dates.ts";
import { useEntryState } from "../lib/entry-state.ts";
import { Banner } from "../parts/banner.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Countdown, WorkedOut } from "../parts/dates.tsx";
import { Section } from "../parts/section.tsx";
import { Icon } from "../shell/icons.tsx";
import { COMMENT_SECTION, ruleSetPath } from "./address.ts";
import { DatesCard, PathCard, Row, useFold, useOpenRows } from "./blocks.tsx";
import {
  type Block,
  type Brief,
  dollars,
  dutyText,
  hasUnseen,
  isDate,
  isDraft,
  lapsedOn,
  otherDates,
  rowsOf,
  rulesBegin,
  takesComments,
  usedIn,
} from "./model.ts";
import {
  Announced,
  Begins,
  DocumentLink,
  DocumentNames,
  Facts,
  Grow,
  INLINE_LINK,
  Lapsed,
  LawDot,
  Linked,
  Months,
  PageTitle,
  Quote,
  Wording,
} from "./parts.tsx";
import { useLawView } from "./view.tsx";

/** The page's anchors. */
export const SECTION = {
  overview: "law-overview",
  comment: COMMENT_SECTION,
  next: "law-next",
  project: "law-project",
  changes: "law-changes",
  duties: "law-duties",
  why: "law-why",
  points: "law-points",
  sets: "law-sets",
  path: "law-path",
  open: "law-open",
  info: "law-info",
  reports: "law-reports",
} as const;

interface Part {
  brief: Brief;
  className?: string;
}

/** Whether it holds, what it is, what it comes to, and on what basis the page says so. */
export function DocumentHeading({ brief, parts, className = "", children }: Part & { parts: string[]; children: ReactNode }) {
  const { words, contentLang, day, dateBeside, place } = useLawView();
  const { published, effective, expires, status, basis, label, headline } = brief;
  const begins = rulesBegin(brief);
  // The days stand in one line: each after the first has its year only where that is another one.
  const next = (date: string) => (published ? dateBeside(date, published) : day(date));
  return (
    <header id={SECTION.overview} className={`max-w-[860px] scroll-mt-16 pb-2 pt-3 lg:pb-4 lg:pt-1 ${className}`}>
      <p className="flex items-baseline gap-2 text-[13px] font-semibold leading-[18px] text-ink-3">
        <LawDot status={status} />
        <span className="num">
          {words.status[status]}
          {" · "}
          {place(brief.place)}
          {/* A document without a name readers know it by is called by its title. */}
          {label !== headline && (
            <>
              {" · "}
              <span lang={contentLang}>{label}</span>
            </>
          )}
        </span>
      </p>
      <PageTitle parts={parts} lang={contentLang} />
      {brief.summary && (
        <p lang={contentLang} className="py-2 text-[17px] leading-7 text-ink-2">
          {brief.summary}
        </p>
      )}
      <Facts
        className="mt-1"
        facts={[
          published && words.published(day(published)),
          effective && (effective === published ? words.sameDay : words.effective(next(effective))),
          begins && words.rulesBegin(next(begins)),
          expires && status !== "expired" && status !== "repealed" && words.expires(next(expires)),
          basis === "register" ? words.checked : basis === "automatic" ? words.automatic : words.basic,
          words.contentNoteShort,
        ]}
      />
      {children}
    </header>
  );
}

/** What a reader must know before trusting the page: what later documents did to it, that it is being checked again, or not explained yet. */
export function Notices({ brief, className = "" }: Part) {
  const { words, day } = useLawView();
  const { final_text, repealed_by, repealed_on, amended_by, original_changed, basis } = brief;
  const told: Array<{ said: string; documents: Brief["amended_by"] }> = [];
  const one = (document: LawDocumentRef) => [{ document, clause: null }];
  if (final_text) told.push({ said: words.finalText, documents: one(final_text) });
  if (repealed_by)
    told.push({
      said: repealed_on ? words[original_changed ? "repealedChecking" : "repealedFrom"](day(repealed_on)) : words.maybeRepealed,
      documents: one(repealed_by),
    });
  if (amended_by.length) told.push({ said: basis === "register" ? words.amendedSince : words.amendedBy, documents: amended_by });
  // The lines on a repeal and on amendments say themselves that it is being checked.
  const changing = original_changed && !repealed_by && !amended_by.length;
  if (!told.length && !changing && basis !== "basic") return null;
  return (
    <div className={`flex flex-col gap-3 ${className}`}>
      {told.map(({ said, documents }) => (
        <Banner key={said} className="!mb-0">
          <span>
            {said}
            <DocumentNames documents={documents} />
          </span>
        </Banner>
      ))}
      {changing && <Banner className="!mb-0">{words.changing}</Banner>}
      {basis === "basic" && (
        <div className="flex items-start gap-3.5 rounded-panel bg-surface px-[18px] py-[18px] shadow-[var(--shadow-card)] lg:px-7 lg:py-6">
          <span className="law-dot mt-2" data-standing="coming" aria-hidden="true" />
          <p className="text-[15px] leading-6 text-ink-3">
            <b className="block text-[17px] leading-6 text-ink">{words.notReadyTitle}</b>
            {words.notReadyText}
          </p>
        </div>
      )}
    </div>
  );
}

/** While a draft takes comments: how long, and where one goes. */
export function Comment({ brief, className }: Part) {
  const { words, today, locale, contentLang } = useLawView();
  const { comment_until, comment_how, dates } = brief;
  if (!takesComments(brief)) return null;
  return (
    <Section id={SECTION.comment} title={words.comment} className={className}>
      {comment_until && (
        <div className="mt-3">
          <Countdown
            left={Math.max(0, daysBetween(today, comment_until))}
            until={comment_until}
            day={{ start: comment_until, end: null, by: false }}
            when=""
            what={words.canComment}
            today={today}
            locale={locale}
          />
          <WorkedOut note={dates.find(({ kind, date }) => kind === "comment" && date === comment_until)?.derived} locale={locale} lang={contentLang} />
        </div>
      )}
      {comment_how && (
        <p lang={contentLang} className="mt-3 text-[15px] leading-6 text-ink-2">
          <Linked text={comment_how} />
        </p>
      )}
    </Section>
  );
}

/** The other days it sets. */
export const ComingUp = ({ brief, className }: Part) => <DatesCard id={SECTION.next} dates={otherDates(brief)} className={className} />;

function Terms({ rows, className = "" }: { rows: Array<[string, ReactNode, lang?: string] | null | false>; className?: string }) {
  return (
    <dl className={`grid grid-cols-[max-content_minmax(0,1fr)] gap-x-5 gap-y-2.5 text-[15px] leading-6 ${className}`}>
      {rows
        .filter((row) => !!row)
        .map(([term, value, lang], i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two figures worked out can read the same.
          <div key={`${i}|${term}`} className="contents">
            <dt lang={lang} className="text-ink-3">
              {term}
            </dt>
            <dd className="num text-ink [overflow-wrap:anywhere]">{value}</dd>
          </div>
        ))}
    </dl>
  );
}

/** The one project a decision is about: whose, what and where, and what it has promised. */
export function Project({ brief, className }: Part) {
  const { words, english, contentLang, day, place } = useLawView();
  const { project } = brief;
  if (!project) return null;
  const facts: Array<[string, string | null, lang?: string]> = [
    [words.amount, project.amount_usd === null ? null : dollars(project.amount_usd, english)],
    [words.investment, project.investment, contentLang],
    [words.company, project.company],
    [words.minerals, project.minerals.join("、") || null, contentLang],
    [words.place, place(project.place)],
    [words.investBy, project.invest_by && day(project.invest_by)],
  ];
  return (
    <Section id={SECTION.project} kind={words.project} title={<span lang={contentLang}>{project.name}</span>} lead className={className}>
      <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-4 lg:grid-cols-3">
        {facts.map(
          ([term, value, lang]) =>
            value && (
              <div key={term}>
                <dt className="text-[13px] leading-[18px] text-ink-4">{term}</dt>
                <dd lang={lang} className="num mt-0.5 text-[17px] font-semibold leading-6 text-ink">
                  {value}
                </dd>
              </div>
            ),
        )}
      </dl>
    </Section>
  );
}

function ChangeProof({ change, url }: { change: LawChange; url: string }) {
  const { words, contentLang, day } = useLawView();
  const { note, later, before_from } = change;
  return (
    <>
      {note && (
        <p lang={contentLang} className="text-[15px] leading-6 text-ink-2">
          {note}
        </p>
      )}
      {(change.quote || change.clause) && <Quote {...change} url={url} />}
      {before_from?.quote && (
        <div>
          <p className="mb-1.5 text-[13px] font-semibold leading-[18px] text-ink-3">{words.oldText}</p>
          <blockquote lang={before_from.quote_language} className="text-[15px] leading-6 text-ink-3 [overflow-wrap:anywhere]">
            “{before_from.quote}”
          </blockquote>
          <p lang={contentLang} className="mt-2 text-[13px] leading-[18px] text-ink-4">
            {before_from.document ? <DocumentLink document={before_from.document} className={INLINE_LINK} /> : before_from.title}
            {before_from.clause && ` · ${before_from.clause}`}
          </p>
        </div>
      )}
      {later && (
        <p className="text-[15px] leading-6">
          <DocumentLink document={later.document} className={INLINE_LINK}>
            {words.laterBy(day(later.on), later.document.label)}
            <Icon name="chevronRight" size={16} className="ml-0.5 inline align-[-3px]" />
          </DocumentLink>
        </p>
      )}
    </>
  );
}

const TITLES = { proposed: "proposed", changed: "changed", laidDown: "laidDown" } as const satisfies Record<Block, string>;

function ChangeRow({ change, block, url, open, onToggle }: { change: LawChange; block: Block; url: string; open: boolean; onToggle: () => void }) {
  const { words, contentLang } = useLawView();
  const compared = block !== "laidDown";
  const [wasWord, isWord] = block === "proposed" ? [words.nowIs, words.wouldBe] : [words.was, words.becomes];
  const { before_state, before, later } = change;
  // Content in Chinese, or one of the page's own words where there was no rule.
  const was =
    before_state === "earlier" && before ? (
      <span lang={contentLang}>{before}</span>
    ) : before_state === "none" ? (
      <span className="text-ink-4">{block === "proposed" ? words.proposedNew : words.change.new}</span>
    ) : null;
  return (
    <Row
      open={open}
      onToggle={onToggle}
      form={compared ? "compared" : undefined}
      proof={change.quote || change.note || change.clause || later ? <ChangeProof change={change} url={url} /> : null}
    >
      <span lang={contentLang} className="text-[15px] leading-6 text-ink-3">
        {change.item}
      </span>
      {compared && (
        <span className="law-row-was text-[15px] leading-6 text-ink-3">
          {/* A phone has no column headings: the word stands before the old wording itself. */}
          {before_state === "earlier" && <span className="text-ink-4 lg:sr-only">{wasWord} </span>}
          {was}
        </span>
      )}
      {compared && (was ? <Grow /> : <span className="hidden lg:block" />)}
      <span className="text-[17px] font-semibold leading-[26px] text-ink">
        {compared && <span className="sr-only">{isWord} </span>}
        {change.now !== null ? (
          <span className={later ? "text-ink-3" : undefined}>
            <Wording now={change.now} before={before_state === "earlier" ? before : null} />
          </span>
        ) : (
          change.change === "removed" && words.change.removed
        )}
        {change.from && <Begins on={change.from} />}
        {later && <span className="mt-0.5 block text-[13px] font-semibold leading-[18px] text-accent">{words.laterChanged}</span>}
      </span>
    </Row>
  );
}

const ROWS_SHOWN = 8;
/** What the document changed, laid down or would change, a rule a row; opening one shows the official words. */
export function Changes({ brief, className }: Part) {
  const { words } = useLawView();
  const { block, rows, restated } = rowsOf(brief);
  const [same, setSame] = useEntryState("restated", false);
  const opened = useOpenRows("open-changes");
  const { list, shown, more } = useFold<HTMLUListElement>("all-changes", rows.length, ROWS_SHOWN);
  if (!rows.length) return null;
  const compared = block !== "laidDown";
  const row = (change: LawChange, i: number, kind: Block) => {
    const key = `${change.item}|${i}`;
    return <ChangeRow key={key} change={change} block={kind} url={brief.url} open={opened.isOpen(key)} onToggle={() => opened.toggle(key)} />;
  };
  return (
    <Section id={SECTION.changes} title={words[TITLES[block]]} lead className={className}>
      {compared && (
        <div className="law-item mt-3 hidden text-[13px] font-semibold leading-[18px] text-ink-3 lg:block" aria-hidden="true">
          <div className="law-row !py-0" data-form="compared">
            <span>{words.rule}</span>
            <span>{block === "proposed" ? words.nowIs : words.was}</span>
            <span />
            <span className="text-accent-ink">{block === "proposed" ? words.wouldBe : words.becomes}</span>
          </div>
        </div>
      )}
      <ul ref={list} className={compared ? "mt-1.5 lg:mt-1" : "mt-2"}>
        {rows.slice(0, shown).map((change, i) => row(change, i, block))}
      </ul>
      {more(words.moreRules)}
      {compared && hasUnseen(rows) && <p className="mt-2 text-[13px] leading-[18px] text-ink-4">{block === "proposed" ? words.unseenNow : words.unseen}</p>}
      {restated.length > 0 && (
        <div className="mt-1">
          <button type="button" aria-expanded={same} onClick={() => setSame(!same)} className={TEXT_BUTTON}>
            {words.restated(restated.length)}
            <Icon name="chevronDown" size={16} className={`transition-[rotate] duration-200 ${same ? "rotate-180" : ""}`} />
          </button>
          <Collapse open={same}>
            <ul>{restated.map((change, i) => row(change, rows.length + i, "laidDown"))}</ul>
          </Collapse>
        </div>
      )}
    </Section>
  );
}

/** When a duty applies, whom it leaves out, and the words that lay it down. */
function DutyProof({ duty, url }: { duty: LawDuty; url: string }) {
  const { words, contentLang } = useLawView();
  const { condition, exceptions } = duty;
  const limits: Array<[string, string | null]> = [
    [words.condition, condition],
    [words.exceptions, exceptions],
  ];
  return (
    <>
      {limits.map(
        ([said, text]) =>
          text && (
            <p key={said} className="text-[15px] leading-6 text-ink-2">
              <span className="text-ink-4">{said}</span>
              <span lang={contentLang}>{text}</span>
            </p>
          ),
      )}
      {(duty.quote || duty.clause) && <Quote {...duty} url={url} />}
    </>
  );
}

/** Who must, may, must not or need not do what, by when, and what happens otherwise. */
export function Duties({ brief, className }: Part) {
  const { words, english, contentLang, day } = useLawView();
  const opened = useOpenRows("open-duties");
  const { list, shown, more } = useFold<HTMLUListElement>("all-duties", brief.duties.length, ROWS_SHOWN);
  if (!brief.duties.length) return null;
  return (
    <Section id={SECTION.duties} title={words.duties} lead className={className}>
      <ul ref={list} className="mt-2">
        {brief.duties.slice(0, shown).map((duty, i) => {
          const key = `${duty.who}|${i}`,
            { lead, action } = dutyText(duty, words, english);
          return (
            <Row
              key={key}
              open={opened.isOpen(key)}
              onToggle={() => opened.toggle(key)}
              proof={duty.quote || duty.clause || duty.condition || duty.exceptions ? <DutyProof duty={duty} url={brief.url} /> : null}
            >
              <span lang={contentLang} className="text-[15px] leading-6 text-ink-3">
                {duty.who}
              </span>
              <span>
                <span className="block text-[17px] font-semibold leading-[26px] text-ink">
                  {lead}
                  <span lang={contentLang}>{action}</span>
                </span>
                {duty.when && (
                  <span lang={contentLang} className="num mt-0.5 block text-[15px] font-semibold leading-6 text-accent-ink">
                    {isDate(duty.when) ? words.by(day(duty.when)) : duty.when}
                  </span>
                )}
                {duty.otherwise && (
                  <span className="mt-0.5 block text-[15px] leading-6 text-ink-3">
                    {words.otherwise}
                    <span lang={contentLang}>{duty.otherwise}</span>
                  </span>
                )}
              </span>
            </Row>
          );
        })}
      </ul>
      {more(words.moreRules)}
    </Section>
  );
}

/** The reason the document gives for itself. */
export function Why({ brief, className }: Part) {
  const { words, contentLang } = useLawView();
  if (!brief.why) return null;
  return (
    <Section id={SECTION.why} title={words.why} lead className={className}>
      <p lang={contentLang} className="mt-3 max-w-[44em] text-[17px] leading-[30px] text-ink-2">
        {brief.why.text}
      </p>
      {brief.why.quote && (
        <div className="mt-3">
          <Quote {...brief.why} clause={null} url={brief.url} />
        </div>
      )}
    </Section>
  );
}

/** What the automatic reading says, for a document not checked line by line. */
export function Points({ brief, className }: Part) {
  const { words, contentLang } = useLawView();
  const opened = useOpenRows("open-points");
  const { list, shown, more } = useFold<HTMLUListElement>("all-points", brief.points.length, ROWS_SHOWN);
  if (!brief.guide && !brief.points.length) return null;
  return (
    <Section id={SECTION.points} title={words.points} note={words.automatic} lead className={className}>
      {brief.guide && (
        <p lang={contentLang} className="mt-3 max-w-[44em] whitespace-pre-line text-[17px] leading-[30px] text-ink-2">
          {brief.guide}
        </p>
      )}
      <ul ref={list} className="mt-2">
        {brief.points.slice(0, shown).map((point, i) => {
          const key = String(i);
          return (
            <Row
              key={key}
              open={opened.isOpen(key)}
              onToggle={() => opened.toggle(key)}
              proof={point.quote || point.clause ? <Quote {...point} url={brief.url} /> : null}
            >
              <span lang={contentLang} className="law-row-wide text-[17px] leading-[26px] text-ink">
                {point.text}
              </span>
            </Row>
          );
        })}
      </ul>
      {more(words.moreRules)}
    </Section>
  );
}

/** The set of rules it belongs to as it stands now, and any others. */
export function Sets({ brief, className }: Part) {
  const { words, english, contentLang, to, today } = useLawView();
  const [first, ...others] = brief.set_facts;
  if (!first) return null;
  const name = (set: { name: string; name_en: string }) => (english ? set.name_en : set.name);
  return (
    <Section
      id={SECTION.sets}
      kind={words.sets}
      // The whole card leads there; the link itself is the name.
      title={
        <IntentLink to={to(ruleSetPath(first.id))} className="transition-colors after:absolute after:inset-0 after:rounded-panel hover:text-accent">
          {name(first)}
          <span className="whitespace-nowrap">
            {"\u2060"}
            <Icon name="chevronRight" size={18} className="ml-0.5 inline align-[-3px] text-ink-4" />
          </span>
        </IntentLink>
      }
      className={className}
    >
      <dl className="mt-2.5 grid gap-2.5">
        {first.facts.slice(0, 3).map((fact) => {
          const lapsed = lapsedOn(fact.until, today);
          return (
            <div key={fact.rule}>
              <dt lang={contentLang} className="text-[13px] leading-[18px] text-ink-4">
                {fact.item}
              </dt>
              <dd className={`text-[15px] leading-[22px] ${lapsed ? "text-ink-4" : "text-ink"}`}>
                {fact.now ? <span lang={contentLang}>{fact.now}</span> : words.change.removed}
                {lapsed && <Lapsed on={lapsed} />}
                {fact.next && <Announced next={fact.next} />}
              </dd>
            </div>
          );
        })}
      </dl>
      <p className="mt-3.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] leading-[18px] text-ink-4">
        <Months changed={first.changed_months} />
        <span className="num" aria-hidden="true">
          {words.monthsChanged(first.changed_months.length)}
        </span>
      </p>
      {others.length > 0 && (
        <p className="relative z-10 mt-3 text-[15px] leading-6 text-ink-3">
          {words.alsoIn}
          {words.colon}
          {others.map((set, i) => (
            <span key={set.id}>
              {i > 0 && words.listComma}
              <IntentLink to={to(ruleSetPath(set.id))} className={INLINE_LINK}>
                {name(set)}
              </IntentLink>
            </span>
          ))}
        </p>
      )}
    </Section>
  );
}

/** The documents that wrote and rewrote the same rules, newest first; this one is the large bead. */
export function Path({ brief, className }: Part) {
  const { words } = useLawView();
  if (brief.path.length < 2) return null;
  const steps = brief.path.map(({ relation, ...step }) => ({ ...step, self: relation === "this" })).reverse();
  return <PathCard id={SECTION.path} title={words.path} note={words.byPublished} steps={steps} className={className} />;
}

/** What we have not settled, said plainly. */
export function Open({ brief, className }: Part) {
  const { words, contentLang } = useLawView();
  const { list, shown, more } = useFold<HTMLDivElement>("all-open", brief.open.length, ROWS_SHOWN);
  if (!brief.open.length) return null;
  return (
    <Section id={SECTION.open} title={words.open} lead className={className}>
      <div ref={list}>
        {brief.open.slice(0, shown).map((point) => (
          <p key={point} lang={contentLang} className="mt-2.5 max-w-[44em] text-[17px] leading-7 text-ink-2">
            <Linked text={point} />
          </p>
        ))}
      </div>
      {more(words.moreRules)}
    </Section>
  );
}

/** Links one under another beside their term: on a phone each line is as tall as a finger needs, the first still level with the term. */
const LINES = "grid gap-1 max-lg:-my-2.5 max-lg:gap-0 max-lg:[&>li]:py-2.5";
const LINE_LINK = "relative text-accent before:absolute before:inset-x-0 before:-inset-y-3.5 hover:text-accent-ink lg:before:inset-y-0";

const RELATIONS: ReadonlyArray<LawRelation["relation"]> = ["updates", "corrects", "repeals", "implements", "related"];
/** The documents this one amends, repeals or rests on, with the clause concerned; those we have open. */
function Related({ relation, related }: { relation: LawRelation["relation"]; related: readonly LawRelation[] }) {
  const { words, contentLang } = useLawView();
  const { list, shown, more } = useFold<HTMLUListElement>(`all-${relation}`, related.length, ROWS_SHOWN);
  return (
    <>
      <ul ref={list} lang={contentLang} className={LINES}>
        {related.slice(0, shown).map(({ title, clause, document }) => (
          <li key={`${title}|${clause}`}>
            {document ? (
              <DocumentLink document={document} className={LINE_LINK}>
                {title}
              </DocumentLink>
            ) : (
              title
            )}
            {clause && <span className="text-ink-3"> · {clause}</span>}
          </li>
        ))}
      </ul>
      {more(words.morePath)}
    </>
  );
}

/** The document's own particulars, what it does to others, its annexes, and the figures we worked out. */
export function Info({ brief, className }: Part) {
  const { words, contentLang, date } = useLawView();
  const [open, setOpen] = useEntryState("derived", false);
  const { original_title, language, number, signed, published, effective, expires, checked_on, relations, attachments, derived } = brief;
  const draft = isDraft(brief.status);
  return (
    <Section id={SECTION.info} title={words.info} className={className}>
      <Terms
        className="mt-3"
        rows={[
          // Where the headline is the title, the page has said it.
          brief.title !== brief.headline && [
            words.title,
            <span key="title" lang={contentLang}>
              {brief.title}
            </span>,
          ],
          original_title !== null &&
            original_title !== brief.title && [
              words.officialTitle,
              <span key="original" lang={language}>
                {original_title}
              </span>,
            ],
          [
            words.authority,
            <span key="authority" lang={contentLang}>
              {brief.authority}
            </span>,
          ],
          number !== null && [
            words.number,
            <span key="number" lang={contentLang}>
              {number}
            </span>,
          ],
          signed !== null && [words.signed, date(signed)],
          published !== null && [words.publishedOn, date(published)],
          !draft && [words.effectiveOn, effective ? date(effective) : brief.basis === "register" ? words.notStated : words.notVerified],
          expires !== null && [words.expiresOn, date(expires)],
          ...RELATIONS.map((relation): [string, ReactNode] | false => {
            const related = relations.filter((one) => one.relation === relation);
            return (
              related.length > 0 && [
                (draft && words.proposedRelation[relation]) || words.relation[relation],
                <Related key={relation} relation={relation} related={related} />,
              ]
            );
          }),
          attachments.length > 0 && [
            words.attachments,
            <ul key="attachments" lang={contentLang} className={LINES}>
              {attachments.map(({ title, url }) => (
                <li key={title}>
                  {url ? (
                    <a href={url} target="_blank" rel="noopener noreferrer" className={LINE_LINK}>
                      {title}
                      <span className="sr-only">{words.opensNew}</span>
                    </a>
                  ) : (
                    title
                  )}
                </li>
              ))}
            </ul>,
          ],
          checked_on !== null && [words.checkedOn, date(checked_on)],
        ]}
      />
      {derived.length > 0 && (
        <>
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={`${TEXT_BUTTON} mt-1`}>
            {words.derived(derived.length)}
            <Icon name="chevronDown" size={16} className={`transition-[rotate] duration-200 ${open ? "rotate-180" : ""}`} />
          </button>
          <Collapse open={open}>
            <Terms
              className="pt-1"
              rows={derived.map(({ value, how }) => {
                const where = usedIn(brief, value, words);
                return [
                  isDate(value) ? date(value) : (where?.figure ?? value),
                  <span key={value} className="text-ink-3">
                    {where && (
                      <span lang={where.content ? contentLang : undefined} className="block text-ink">
                        {where.text}
                      </span>
                    )}
                    <span lang={contentLang}>
                      <Linked text={how} />
                    </span>
                  </span>,
                  isDate(value) ? undefined : contentLang,
                ];
              })}
            />
          </Collapse>
        </>
      )}
    </Section>
  );
}

/** News that links to this official text. */
export function Reports({ brief, className }: Part) {
  const { words, contentLang, to } = useLawView();
  if (!brief.reports.length) return null;
  return (
    <Section id={SECTION.reports} title={words.reports} className={className}>
      <ul className="mt-1">
        {brief.reports.map(({ id, title }) => (
          <li key={id}>
            <IntentLink
              to={to(`/items/${encodeURIComponent(id)}`)}
              lang={contentLang}
              className="block py-[11px] text-[15px] leading-[22px] text-ink transition-colors hover:text-accent"
            >
              {title}
            </IntentLink>
          </li>
        ))}
      </ul>
    </Section>
  );
}
