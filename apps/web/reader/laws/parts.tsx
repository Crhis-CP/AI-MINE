// Small parts the law pages share (TASK-1071): the dot of a state, the step from before to after, an official quotation
// with where it stands, and the links that lead to a document or to its official text.
import type { LawDocumentRef, LawStatus } from "@amp/contracts/http/laws";
import { type ComponentProps, type ReactNode, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Headline } from "../parts/headline.tsx";
import { IntentLink } from "../parts/link.tsx";
import { useSay } from "../parts/toast.tsx";
import { Icon } from "../shell/icons.tsx";
import { lawPath } from "./address.ts";
import { changedWords, lastTwelveMonths, standing } from "./model.ts";
import { type Looked, TEXT_SECTION, useFullText } from "./text-context.tsx";
import { useLawView } from "./view.tsx";

export function LawDot({ status, className = "" }: { status: LawStatus; className?: string }) {
  return <span className={`law-dot ${className}`} data-standing={standing(status)} aria-hidden="true" />;
}

/** From what it was to what it is; where the page begins with it, the beads `arrive` one after another. */
export function Grow({ arrive = false }: { arrive?: boolean }) {
  const bead = arrive ? "pop-in" : undefined;
  return (
    <span className="law-grow" aria-hidden="true">
      <i className={bead} />
      <i className={bead} />
      <i className={bead} />
    </span>
  );
}

/** The page's title; `parts` are the pieces a line may end between (story/title.server.ts). */
export function PageTitle({ parts, lang }: { parts: string[]; lang?: string }) {
  return (
    <h1 lang={lang} className="ev-headline mb-1 mt-2.5 text-[34px] font-bold leading-[43px] text-ink [text-spacing-trim:trim-start]">
      <Headline parts={parts} />
    </h1>
  );
}

/** Small facts in a row: whose it is, when, on what basis. Empty ones are left out. */
export function Facts({ facts, className = "" }: { facts: Array<ReactNode | null | false>; className?: string }) {
  const shown = facts.filter(Boolean);
  return (
    <ul className={`ev-facts text-[13px] leading-5 text-ink-4 ${className}`}>
      {shown.map((fact, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the facts of one document never move.
        <li key={i} className="num">
          {fact}
        </li>
      ))}
    </ul>
  );
}

/** A link within a line of text, with a finger's room around it however short it is. */
export const INLINE_LINK =
  "relative font-semibold text-accent before:absolute before:-inset-y-3.5 before:left-1/2 before:w-[calc(100%+16px)] before:min-w-11 before:-translate-x-1/2 hover:text-accent-ink";

const PLACE_LINK =
  "relative inline-flex items-center gap-1 whitespace-nowrap text-[15px] font-semibold leading-6 text-accent before:absolute before:-inset-x-2 before:-inset-y-2.5 hover:text-accent-ink";
/** A link to an official page; it opens beside the reader's place. */
export function OfficialLink({ href, className = "", children }: { href: string; className?: string; children: ReactNode }) {
  const { words } = useLawView();
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={`${PLACE_LINK} ${className}`}>
      {children}
      <Icon name="external" size={15} />
      <span className="sr-only">{words.opensNew}</span>
    </a>
  );
}

/** Another document by the name readers know it by, on one line with what it concluded or alone. */
export function DocumentLink({
  document,
  className = "",
  children,
  ...rest
}: { document: LawDocumentRef; children?: ReactNode } & Omit<ComponentProps<typeof IntentLink>, "to" | "children">) {
  const { to, contentLang } = useLawView();
  return (
    <IntentLink to={to(lawPath(document.id))} lang={contentLang} className={className} {...rest}>
      {children ?? document.label}
    </IntentLink>
  );
}

const NAMED = 3;
/** Documents named one after another at the end of a sentence, each with the clauses concerned; of many the first few. */
export function DocumentNames({ documents }: { documents: ReadonlyArray<{ document: LawDocumentRef; clause?: string | null }> }) {
  const { words, contentLang } = useLawView();
  const rest = documents.length - NAMED;
  return (
    <>
      {documents.slice(0, NAMED).map(({ document, clause }, i) => (
        <span key={document.id}>
          {i > 0 && words.listComma}
          <DocumentLink document={document} className={INLINE_LINK} />
          {clause && <span lang={contentLang}>（{clause}）</span>}
        </span>
      ))}
      {rest > 0 && words.listComma + words.andMore(rest)}
    </>
  );
}

const ADDRESS = /(https?:\/\/[^\s，。；、）]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)/;
/** A web address as one reads it aloud, which may break after each of its parts. */
const spelled = (address: string) =>
  address
    .replace(/^https?:\/\/(?:www\.)?|\/$/g, "")
    .split(/(?<=\/)/)
    // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one address never move.
    .flatMap((piece, i) => (i ? [<wbr key={i} />, piece] : [piece]));
/** Text with its web and mail addresses made into links. */
export function Linked({ text }: { text: string }) {
  return text.split(ADDRESS).map((part, i) =>
    i % 2 === 0 ? (
      part
    ) : (
      <a
        // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one sentence never move.
        key={i}
        href={part.includes("@") ? `mailto:${part}` : part}
        target={part.includes("@") ? undefined : "_blank"}
        rel="noopener noreferrer"
        className={`${INLINE_LINK} ${part.includes("@") ? "whitespace-nowrap" : "[overflow-wrap:anywhere]"}`}
      >
        {part.includes("@") ? part : spelled(part)}
      </a>
    ),
  );
}

/** What a rule says; with what it said before, the words that are new stand out. */
export function Wording({ now, before }: { now: string; before?: string | null }) {
  const { contentLang } = useLawView();
  return (
    <span lang={contentLang}>
      {before
        ? changedWords(before, now).map(({ text, fresh }, i) =>
            fresh ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one wording never move.
              <mark key={i} className="law-new">
                {text}
              </mark>
            ) : (
              text
            ),
          )
        : now}
    </span>
  );
}

const Ring = () => <span className="law-dot mr-2 inline-block align-[1px]" data-standing="coming" aria-hidden="true" />;

/** A line under a rule that says when or whose the wording after it is; `coming` where it is not the rule yet. */
export function Aside({ word, coming, children }: { word: ReactNode; coming?: boolean; children: ReactNode }) {
  const { contentLang } = useLawView();
  return (
    <span className={`mt-1 block text-[15px] font-normal leading-6 ${coming ? "text-ink-2" : "text-ink-3"}`}>
      {coming && <Ring />}
      <span className={coming ? "font-semibold text-accent-ink" : "text-ink-4"}>{word} </span>
      <span lang={contentLang}>{children}</span>
    </span>
  );
}

/** Announced and not begun yet: from when, and what the rule will say. */
export function Announced({ next }: { next: { on: string; now: string | null } }) {
  const { words, day } = useLawView();
  return (
    <Aside word={words.from(day(next.on))} coming>
      {next.now ?? words.missingRule.removed}
    </Aside>
  );
}

/** Under a rule that begins on a day of its own, not on the day its document took effect. */
export function Begins({ on }: { on: string }) {
  const { words, day, date, today } = useLawView();
  const coming = on > today;
  return (
    <span className={`mt-0.5 block text-[15px] leading-6 ${coming ? "font-semibold text-accent-ink" : "font-normal text-ink-4"}`}>
      {coming && <Ring />}
      {words.begins(coming ? day(on) : date(on))}
    </span>
  );
}

/** Under a wording that ran out with its document: since when, and that nothing newer is here. */
export function Lapsed({ on }: { on: string }) {
  const { words, day } = useLawView();
  return <span className="mt-1 block text-[15px] leading-6 text-ink-3">{words.lapsed(day(on))}</span>;
}

interface Quoted {
  quote: string | null;
  quote_language: string;
  clause: string | null;
  quote_from: { title: string; url: string | null } | null;
}

/**
 * The official words behind a line, in their own language, with the clause and the way to the words around them: to the
 * full text on this page where it is here, otherwise to the official page.
 */
export function Quote({ quote, quote_language, clause, quote_from, url }: Quoted & { url: string | null }) {
  const { words, contentLang } = useLawView();
  const full = useFullText();
  const say = useSay();
  const caption = useRef<HTMLElement>(null);
  const [looked, setLooked] = useState<Looked | "looking" | null>(null);
  const look = async (link: HTMLElement) => {
    setLooked("looking");
    const came = await full!.show({ quote, quote_language, clause }, link);
    flushSync(() => setLooked(came));
    if (came === "missing") caption.current?.querySelector<HTMLElement>("a")?.focus({ preventScroll: true });
    if (came === "unread") say(words.textUnread, { alert: true, action: { label: words.retry, act: () => void look(link) } });
  };
  const page = quote_from?.url ?? url;
  // A clause that already names its annex (附件一第29条) says where it stands by itself.
  const annex = quote_from && !(clause && /^附[件表录则]/.test(clause)) ? words.attachment(quote_from.title) : null;
  const where = [clause, annex].filter(Boolean).join(" · ");
  return (
    <figure>
      {quote && (
        <blockquote lang={quote_language} className="text-[15px] leading-6 text-ink-2 [overflow-wrap:anywhere]">
          “{quote}”
        </blockquote>
      )}
      <figcaption ref={caption} className={`flex flex-wrap items-center justify-between gap-x-4 gap-y-1 ${quote ? "mt-2" : ""}`}>
        <span lang={contentLang} className="text-[13px] leading-[18px] text-ink-4">
          {where}
        </span>
        {!full || !url || quote_from || looked === "missing" ? (
          // What was looked for in vain is said where it was asked for, with the way on.
          <span role="status" className={looked ? "fade-in flex flex-wrap items-center gap-x-3 gap-y-1" : "contents"}>
            {looked && <span className="text-[15px] leading-6 text-ink-3">{words.quoteNotFound}</span>}
            {page && <OfficialLink href={page}>{words.original}</OfficialLink>}
          </span>
        ) : (
          <a
            href={`#${TEXT_SECTION}`}
            aria-busy={looked === "looking"}
            onClick={(event) => {
              event.preventDefault();
              if (looked !== "looking") void look(event.currentTarget);
            }}
            className={PLACE_LINK}
          >
            <span data-waiting={looked === "looking"} className="waiting inline-flex items-center gap-1">
              {words.inText}
              <Icon name="arrowDown" size={15} />
            </span>
          </a>
        )}
      </figcaption>
    </figure>
  );
}

/** Which of the last twelve months saw a change, a bead a month. */
export function Months({ changed, named = false }: { changed: readonly string[]; named?: boolean }) {
  const { today, words } = useLawView();
  const months = lastTwelveMonths(changed, today);
  const name = (i: number) => named && <span className="num text-[13px] leading-[18px] text-ink-4">{words.month(months.at(i)!.month, false)}</span>;
  return (
    <span className="inline-flex items-center gap-2" role="img" aria-label={words.monthsChanged(months.filter((month) => month.changed).length)}>
      {name(0)}
      <span className="law-months">
        {months.map(({ month, changed: on }) => (
          <i key={month} data-changed={on ? "" : undefined} />
        ))}
      </span>
      {name(-1)}
    </span>
  );
}
