// The full text of a document (TASK-1071): in our translation, in the original, side by side, or only what the official
// page has changed since an earlier copy. The page opens with its first paragraphs; the browser reads the rest once the
// reader comes near, so the browser's own search finds all of it.
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRevalidator } from "react-router";
import { scrollBehavior } from "../../app/lib/motion.ts";
import { Link } from "../parts/link.tsx";
import { Menu } from "../parts/menu.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Choice } from "../parts/choice.tsx";
import { Section } from "../parts/section.tsx";
import { Icon } from "../shell/icons.tsx";
import { OfficialLink } from "./parts.tsx";
import { blockId, TEXT_SECTION, useFullText } from "./text-context.tsx";
import {
  aroundChanges,
  articleOf,
  type ChangedProvision,
  contentsOf,
  type DiffSpan,
  findWords,
  isHeading,
  type LawText,
  markArticle,
  runsOf,
  type TextBlock,
  type TextChanges,
  type TextLanguage,
} from "./text-model.ts";
import { readChanges, type Stream } from "./text-read.ts";
import { useLawView } from "./view.tsx";

/** Whether the reader has come within a screen of it. */
function useNear<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near || !ref.current) return;
    const watch = new IntersectionObserver(([entry]) => entry?.isIntersecting && setNear(true), { rootMargin: "100% 0px" });
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [near]);
  return [ref, near] as const;
}

/** A language by its name in the interface's own ("西班牙语", "Spanish"). */
function languageName(code: string, english: boolean): string {
  try {
    return new Intl.DisplayNames([english ? "en" : "zh-CN"], { type: "language" }).of(code.split("-")[0]!) ?? code;
  } catch {
    return code;
  }
}

function useLanguageWords(languages: readonly TextLanguage[]) {
  const { words, english } = useLawView();
  const originals = languages.filter(({ kind }) => kind === "original").length;
  return {
    /** In the switch, as short as can be told apart. */
    short: ({ kind, language }: TextLanguage) =>
      kind === "ai_translation"
        ? words.translation
        : kind === "official_translation"
          ? words.officialIn(languageName(language, english))
          : originals > 1
            ? words.originalIn(languageName(language, english))
            : words.originalText,
    /** Over the text: what it is, and whose. */
    long: ({ kind, language, body }: TextLanguage) =>
      kind === "ai_translation"
        ? words.aiTranslation
        : kind === "official_translation"
          ? `${words.officialIn(languageName(language, english))}${body ? `${words.colon}${body}` : ""}`
          : words.originalIn(languageName(language, english)),
  };
}

function Words({ block, language }: { block: TextBlock; language: string }) {
  const { semantic_html: html, table_rows: rows, links, source_annotations: notes } = block;
  const { words } = useLawView();
  const text = block.text.trimStart(),
    article = html ? null : articleOf(text);
  const marked = html && (
    // biome-ignore lint/security/noDangerouslySetInnerHtml: The publisher sanitizes every block; scripts, handlers, styles and media are removed.
    <div className="law-html" dangerouslySetInnerHTML={{ __html: markArticle(html) }} />
  );
  return (
    <div lang={language} className="min-w-0">
      {(html ? /<table[\s>]/i.test(html) : rows) ? (
        <section
          aria-label={words.table}
          // biome-ignore lint/a11y/noNoninteractiveTabindex: a table wider than the page is scrolled with the arrow keys.
          tabIndex={0}
          className="law-table"
        >
          {marked || (
            <table>
              <tbody>
                {rows!.map((row, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the rows of one table never move.
                  <tr key={i}>
                    {row.map((cell, n) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: nor do its cells.
                      <td key={n}>{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      ) : (
        marked || (
          <p className="whitespace-pre-wrap">
            {article && <b>{article}</b>}
            {text.slice(article?.length ?? 0)}
          </p>
        )
      )}
      {/* A marked-up block has its links in place. */}
      {!html &&
        links.map(({ href, label }) => (
          <OfficialLink key={href} href={href} className="mr-4">
            {label}
          </OfficialLink>
        ))}
      {!!notes?.length && (
        <details className="text-[15px] leading-6 text-ink-3">
          <summary className="inline-flex min-h-11 cursor-pointer items-center font-semibold text-accent">{words.sourceNotes}</summary>
          <dl>
            {notes.map(({ annotation_id, name, value }) => (
              <div key={annotation_id} className="mb-1.5">
                <dt className="inline text-ink-4">{name}</dt> <dd className="inline">{value}</dd>
              </div>
            ))}
          </dl>
        </details>
      )}
    </div>
  );
}

/** A paragraph, an article, a heading or a table of the text; `other` is the same one in the other language. */
const Block = memo(function Block({
  block,
  language,
  other,
  otherLanguage,
  found,
}: {
  block: TextBlock;
  language: string;
  /** Undefined while it is on its way. */
  other?: TextBlock;
  otherLanguage?: string;
  /** A quotation led here. */
  found: boolean;
}) {
  return (
    <div id={blockId(block.block_id)} tabIndex={-1} className="law-block" data-heading={isHeading(block) ? "" : undefined} data-found={found ? "" : undefined}>
      <div className={otherLanguage && "law-beside"}>
        <Words block={block} language={language} />
        {otherLanguage && (other ? <Words block={other} language={otherLanguage} /> : <div className="skeleton h-5" />)}
      </div>
    </div>
  );
});

function Spans({ spans }: { spans: readonly DiffSpan[] }) {
  const { words } = useLawView();
  return spans.map(({ op, text }, i) =>
    op === "equal" ? (
      text
    ) : op === "insert" ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the pieces of one comparison never move.
      <ins key={i}>
        <span className="sr-only">{words.inserted}</span>
        {text}
      </ins>
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: as above.
      <del key={i}>
        <span className="sr-only">{words.deleted}</span>
        {text}
      </del>
    ),
  );
}

function Provision({ provision, language }: { provision: ChangedProvision; language: string }) {
  const { words } = useLawView();
  const [whole, setWhole] = useState(false);
  const { kind, label, was, spans } = provision;
  const around = aroundChanges(spans);
  return (
    <li className="law-block">
      <p className="text-[15px] leading-6 text-ink-3">
        <b lang={language} className="text-ink">
          {kind !== "removed" && was ? `${was} → ${label}` : label}
        </b>{" "}
        · {words.provision[kind]}
      </p>
      <p lang={language} className="whitespace-pre-wrap">
        <Spans spans={whole || !around ? spans : around} />
      </p>
      {around && (
        <button type="button" aria-expanded={whole} onClick={() => setWhole(!whole)} className={TEXT_BUTTON}>
          {whole ? words.fewer : words.wholeProvision}
        </button>
      )}
    </li>
  );
}

const PROVISIONS_SHOWN = 12;
/** What the official page itself has changed since we first kept a copy of it, an article a row. */
function ChangedText({ policy, first }: { policy: string; first: TextChanges | null }) {
  const { words, day, to } = useLawView();
  const [changes, setChanges] = useState(first);
  const [asked, setAsked] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [all, setAll] = useState(false);
  useEffect(() => {
    if (!asked) return;
    const controller = new AbortController();
    setFailed(false);
    readChanges(policy, asked, controller.signal)
      .then(setChanges)
      .catch(() => !controller.signal.aborted && setFailed(true))
      .finally(() => !controller.signal.aborted && setAsked(null));
    return () => controller.abort();
  }, [asked, policy]);
  if (!changes) return <p className="py-3 text-ink-3">{words.noComparison}</p>;
  const { from, others, counts, provisions, language } = changes;
  const copy = (one: { day: string | null }) => (one.day ? words.copyOf(day(one.day)) : words.earlierCopy);
  const rest = provisions.length - PROVISIONS_SHOWN;
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[15px] leading-6 text-ink-3">
        {others.length > 1 ? (
          <label className="inline-flex min-h-11 items-center gap-2">
            {words.comparedWith}
            <select
              value={asked ?? from.revision}
              disabled={asked !== null}
              onChange={(event) => setAsked(event.target.value)}
              className="min-h-11 rounded-control bg-bg-sunk px-3 text-[15px] font-semibold text-ink"
            >
              {others.map((one) => (
                <option key={one.revision} value={one.revision}>
                  {copy(one)}
                </option>
              ))}
            </select>
          </label>
        ) : (
          <span className="inline-flex min-h-11 items-center">
            {words.comparedWith}
            {copy(from)}
          </span>
        )}
        <span>{provisions.length ? words.changeCounts(counts) : words.sameWords}</span>
        {provisions.length > 0 && (
          <span>
            <ins>{words.insertedSample}</ins> <del>{words.deletedSample}</del>
          </span>
        )}
      </div>
      {failed && (
        <p role="alert" className="py-1 text-[15px] leading-6 text-ink-3">
          {words.textUnread}
        </p>
      )}
      <ul>
        {(all ? provisions : provisions.slice(0, PROVISIONS_SHOWN)).map((provision, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: an annex numbers its articles from 1 again; the rows of one comparison never move.
          <Provision key={`${from.revision}|${i}`} provision={provision} language={language} />
        ))}
      </ul>
      <p className="flex flex-wrap gap-x-5">
        {rest > 0 && (
          <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className={TEXT_BUTTON}>
            {all ? words.fewer : words.moreRules(rest)}
          </button>
        )}
        <Link reloadDocument to={to(`/policies/${encodeURIComponent(policy)}/history`)} className={TEXT_BUTTON}>
          {words.allCopies}
          <Icon name="chevronRight" size={16} />
        </Link>
      </p>
    </>
  );
}

/** The block the reader has at the top of the screen, and how far down it stands: a change of language keeps it there. */
function topBlock(section: HTMLElement | null): { id: string; top: number } | null {
  for (const block of section?.querySelectorAll<HTMLElement>(".law-block[id]") ?? []) {
    const { top, bottom } = block.getBoundingClientRect();
    if (bottom > 120) return top < window.innerHeight ? { id: block.id, top } : null;
  }
  return null;
}

const QUOTED = "law-quote";
/** How many paragraphs on a quotation may still go on. */
const GOES_ON = 6;
/** The words of a quotation from a block on, one range for each run it leaves nothing out of. */
function wordsIn(block: HTMLElement, quote: string): Range[] {
  const nodes: Array<{ node: Text; from: number }> = [];
  let text = "";
  for (let at: Element | null = block, n = 0; at && n < GOES_ON; at = at.nextElementSibling, n++) {
    const walker = document.createTreeWalker(at, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      nodes.push({ node, from: text.length });
      text += node.data;
    }
  }
  const place = (at: number) => {
    const { node, from } = nodes.findLast((one) => one.from <= at)!;
    return [node, at - from] as const;
  };
  return runsOf(quote).flatMap((run) => {
    const found = findWords(text, run);
    if (!found) return [];
    const range = document.createRange(),
      [last, end] = place(found[1] - 1);
    range.setStart(...place(found[0]));
    range.setEnd(last, end + 1);
    return [range];
  });
}

/** What is left to say under the last paragraph that is here. */
function End({ stream, onMore }: { stream: Stream; onMore: () => void }) {
  const { words } = useLawView();
  const { rows, total, next, state } = stream;
  if (state === "unread" || state === "busy")
    return (
      <div role="status" className="grid gap-3 py-3">
        <span className="sr-only">{words.reading}</span>
        <div className="skeleton h-5" />
        <div className="skeleton h-5 w-11/12" />
        <div className="skeleton h-5 w-3/5" />
      </div>
    );
  if (state === "failed")
    return (
      <p role="alert" className="flex flex-wrap items-center gap-x-3 text-ink-3">
        {rows.length ? words.restUnread : words.textUnread}
        <button type="button" onClick={onMore} className={TEXT_BUTTON}>
          {words.retry}
        </button>
      </p>
    );
  if (next)
    return (
      <button type="button" onClick={onMore} className={TEXT_BUTTON}>
        {words.moreText(total - rows.length)}
      </button>
    );
  return rows.length < total ? <p className="py-2 text-[15px] leading-6 text-ink-3">{words.stillTranslating(total - rows.length)}</p> : null;
}

const BAR_BUTTON = "inline-flex min-h-11 items-center justify-center gap-1 whitespace-nowrap rounded-full px-2 text-[15px] font-semibold text-accent";

/** Null on a page whose document has no text here. */
export function TextSection({ url, text, className }: { url: string; text: LawText | "unread" | null; className?: string }) {
  const { words, day, to } = useLawView();
  const { revalidate, state } = useRevalidator();
  const full = useFullText();
  const [ref, near] = useNear<HTMLDivElement>();
  const names = useLanguageWords(full?.text.languages ?? []);
  const place = useRef<{ id: string; top: number; until: number } | null>(null);
  const { view, pair, found, read } = full ?? {};
  const shown = full?.text.languages.find(({ id }) => id === view);
  const needed = view === "both" ? pair : shown ? [shown] : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: reads once the reader comes near, and again for another view.
  useEffect(() => {
    if (near) for (const language of needed ?? []) void read?.(language);
  }, [near, view]);
  // After another language was drawn: the paragraph the reader was at stands where it stood.
  useLayoutEffect(() => {
    const kept = place.current;
    if (!kept) return;
    const block = document.getElementById(kept.id);
    if (block) window.scrollBy({ top: block.getBoundingClientRect().top - kept.top, behavior: "instant" });
    if (block || performance.now() > kept.until) place.current = null;
  });
  // A quotation led here.
  useEffect(() => {
    const block = found?.block && document.getElementById(blockId(found.block));
    if (!block) return;
    const words = found.quote ? wordsIn(block, found.quote) : [];
    // An article can be taller than the screen: its quoted words are what comes into view, a third of the way down.
    const { top, height } = (words[0] ?? block).getBoundingClientRect();
    window.scrollBy({ top: top - Math.max(140, (window.innerHeight - height) / 3), behavior: scrollBehavior() });
    block.focus({ preventScroll: true });
    if (!words.length || typeof Highlight === "undefined") return;
    CSS.highlights.set(QUOTED, new Highlight(...words));
    return () => void CSS.highlights.delete(QUOTED);
  }, [found]);

  if (text === "unread")
    return (
      <Section id={TEXT_SECTION} title={words.fullText} lead className={className}>
        <p className="mt-2 flex flex-wrap items-center gap-x-3 text-[17px] leading-7 text-ink-3">
          {words.textUnread}
          <button type="button" disabled={state !== "idle"} onClick={() => void revalidate()} className={TEXT_BUTTON}>
            {words.retry}
          </button>
        </p>
      </Section>
    );
  if (!full || !text || !view) return null;
  const { languages, older, gone, changes, compare, policy } = text;
  const main = view === "both" ? pair![0] : shown;
  const stream = main && full.streamOf(main.id);
  const other = view === "both" ? pair![1] : null;
  const beside = other && new Map(full.streamOf(other.id).rows.map((block) => [block.block_id, block]));
  const contents = stream ? contentsOf(stream.rows) : [];
  const options: Array<[string, string]> = languages.map((language) => [language.id, names.short(language)]);
  if (pair) options.push(["both", words.sideBySide]);
  if (changes || compare) options.push(["changes", words.changedText]);
  const jump = (id: string) => {
    const block = document.getElementById(blockId(id));
    block?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
    block?.focus({ preventScroll: true });
  };
  return (
    <Section id={TEXT_SECTION} title={words.fullText} end={<OfficialLink href={url}>{words.original}</OfficialLink>} lead className={className}>
      <div ref={ref} id="compare">
        <p className="mt-1 text-[13px] leading-[18px] text-ink-4">
          {main && [names.long(main), stream!.total > 0 && words.paragraphs(stream!.total)].filter(Boolean).join(" · ")}
          {!main && words.changedNote}
        </p>
        {(older || gone) && (
          <p className="mt-3 flex flex-wrap items-center gap-x-3 rounded-[12px] bg-bg-sunk px-4 py-2 text-[15px] leading-6 text-ink-2">
            {older ? words.olderCopy(day(older)) : words.copyGone}
            {older && (
              <Link reloadDocument to={to(`/policies/${encodeURIComponent(policy)}#${TEXT_SECTION}`)} className={TEXT_BUTTON}>
                {words.currentCopy}
              </Link>
            )}
          </p>
        )}
        {stream?.excerpt && <p className="mt-3 text-[15px] leading-6 text-ink-2">{words.excerpt}</p>}
        {found && !found.block && (
          <p role="status" className="mt-3 text-[15px] leading-6 text-ink-2">
            {words.quoteNotFound}
          </p>
        )}
        {(options.length > 1 || contents.length > 2 || found?.block) && (
          <div className="law-text-bar">
            {options.length > 1 && (
              <Choice
                label={words.textViews}
                value={view}
                options={options}
                onChange={(next) => {
                  const top = topBlock(ref.current);
                  place.current = top && next !== "changes" ? { ...top, until: performance.now() + 4_000 } : null;
                  full.open(next);
                }}
              />
            )}
            <div className="ml-auto flex shrink-0 items-center gap-1">
              {found?.block && (
                <button type="button" aria-label={words.backToQuote} onClick={full.back} className={`press ${BAR_BUTTON}`}>
                  <Icon name="arrowUp" size={16} />
                  <span className="lg:hidden">{words.backShort}</span>
                  <span className="hidden lg:inline">{words.backToQuote}</span>
                </button>
              )}
              {contents.length > 2 && (
                // A phone has room for one of the two.
                <div className={found?.block ? "hidden lg:block" : undefined}>
                  <Menu
                    label={words.contents}
                    className={`press ${BAR_BUTTON} max-lg:w-11`}
                    panel="right-0 top-12 origin-top-right max-h-[60vh] w-[min(320px,76vw)] overflow-y-auto"
                    trigger={
                      <>
                        <Icon name="list" size={20} className="lg:hidden" />
                        <span className="hidden lg:inline">{words.contents}</span>
                        <Icon name="chevronDown" size={16} className="hidden lg:block" />
                      </>
                    }
                  >
                    {(close) =>
                      contents.map(({ id, title }) => (
                        <button
                          key={id}
                          type="button"
                          role="menuitem"
                          lang={main!.language}
                          onClick={() => {
                            close();
                            jump(id);
                          }}
                          className="press-row block min-h-11 w-full px-4 py-2.5 text-left text-[15px] leading-[22px] text-ink-2 hover:bg-bg-sunk hover:text-ink"
                        >
                          {title}
                        </button>
                      ))
                    }
                  </Menu>
                </div>
              )}
            </div>
          </div>
        )}
        <div className="law-text" data-both={other ? "" : undefined}>
          {main && stream ? (
            <>
              {stream.rows.map((block) => (
                <Block
                  key={block.block_id}
                  block={block}
                  language={main.language}
                  other={beside?.get(block.block_id)}
                  otherLanguage={other?.language}
                  found={found?.block === block.block_id}
                />
              ))}
              <End
                stream={stream}
                onMore={() => {
                  for (const language of needed ?? []) void full.read(language);
                }}
              />
            </>
          ) : (
            <ChangedText policy={policy} first={changes} />
          )}
        </div>
      </div>
    </Section>
  );
}
