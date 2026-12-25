// The full text of a document (TASK-1071): in our translation, in the original, side by side, or only what the official
// page has changed since an earlier copy. The page opens with its first paragraphs; the browser reads the rest once the
// reader comes near, so the browser's own search finds all of it.
import { memo, type MouseEvent, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useEntryState } from "../lib/entry-state.ts";
import { keepPlace } from "../lib/hold-place.ts";
import { grow } from "../lib/motion.ts";
import { goTo, point } from "../lib/scroll.ts";
import { arrive } from "../parts/awaited.tsx";
import { Link } from "../parts/link.tsx";
import { Menu } from "../parts/menu.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { Choice } from "../parts/choice.tsx";
import { useMore } from "../parts/more.tsx";
import { Swap } from "../parts/motion.tsx";
import { Opens } from "../parts/opens.tsx";
import { Section } from "../parts/section.tsx";
import { useSay } from "../parts/toast.tsx";
import { Icon } from "../shell/icons.tsx";
import { useMending, useRetrying } from "../shell/Offline.tsx";
import { OfficialLink } from "./parts.tsx";
import { blockId, type Place, TEXT_SECTION, useFullText } from "./text-context.tsx";
import {
  aroundChanges,
  articleAt,
  articleOf,
  articleOfChange,
  type ChangedProvision,
  contentsOf,
  type DiffSpan,
  findWords,
  isHeading,
  type LawText,
  markArticle,
  rowOf,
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
        <Opens name={`notes-${block.block_id}`} label={words.sourceNotes}>
          <dl className="text-[15px] leading-6 text-ink-3">
            {notes.map(({ annotation_id, name, value }) => (
              <div key={annotation_id} className="mb-1.5">
                <dt className="inline text-ink-4">{name}</dt> <dd className="inline">{value}</dd>
              </div>
            ))}
          </dl>
        </Opens>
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
  const wording = useRef<HTMLParagraphElement>(null);
  const { kind, label, was, spans } = provision;
  const around = aroundChanges(spans);
  const turn = ({ currentTarget }: MouseEvent) => {
    if (whole) keepPlace(currentTarget, () => setWhole(false));
    else grow(wording.current, () => setWhole(true));
  };
  return (
    <li className="law-block" data-change={articleOfChange(provision) ?? 0}>
      <p className="text-[15px] leading-6 text-ink-3">
        <b lang={language} className="text-ink">
          {kind !== "removed" && was ? `${was} → ${label}` : label}
        </b>{" "}
        · {words.provision[kind]}
      </p>
      <p ref={wording} lang={language} className="whitespace-pre-wrap">
        <Spans spans={whole || !around ? spans : around} />
      </p>
      {around && (
        <button type="button" aria-expanded={whole} onClick={turn} className={TEXT_BUTTON}>
          <Swap id={whole ? 1 : 0}>{whole ? words.fewer : words.wholeProvision}</Swap>
        </button>
      )}
    </li>
  );
}

const PROVISIONS_SHOWN = 12;
/** What the official page itself has changed since we first kept a copy of it, an article a row. */
function ChangedText({ policy, first }: { policy: string; first: TextChanges | null }) {
  const { words, day, to } = useLawView();
  const say = useSay();
  const [changes, setChanges] = useEntryState("text-changes", first);
  const [asked, setAsked] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const { list, shown, more } = useMore<HTMLUListElement>({
    name: "provisions",
    total: changes?.provisions.length ?? 0,
    first: PROVISIONS_SHOWN,
    say: words.moreRules,
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked for once a choice.
  useEffect(() => {
    if (!asked) return;
    const controller = new AbortController();
    const done = (act: () => void) => {
      if (controller.signal.aborted) return;
      act();
      setAsked(null);
    };
    readChanges(policy, asked, controller.signal).then(
      (read) =>
        done(() => {
          setChanges(read);
          arrive(box.current);
        }),
      () => done(() => say(words.compareUnread, { alert: true, action: { label: words.retry, act: () => setAsked(asked) } })),
    );
    return () => controller.abort();
  }, [asked, policy]);
  if (!changes) return <p className="py-3 text-ink-3">{words.noComparison}</p>;
  const { from, others, counts, provisions, language } = changes;
  const copy = (one: { day: string | null }) => (one.day ? words.copyOf(day(one.day)) : words.earlierCopy);
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[15px] leading-6 text-ink-3">
        {others.length > 1 ? (
          <label className="inline-flex min-h-11 items-center gap-2">
            {words.comparedWith}
            <select
              value={asked ?? from.revision}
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
      <div ref={box} data-waiting={asked !== null} className="waiting">
        <ul ref={list}>
          {provisions.slice(0, shown).map((provision, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: an annex numbers its articles from 1 again; the rows of one comparison never move.
            <Provision key={`${from.revision}|${i}`} provision={provision} language={language} />
          ))}
        </ul>
      </div>
      <p className="flex flex-wrap gap-x-5">
        {more}
        <Link to={to(`/policies/${encodeURIComponent(policy)}/history`)} className={TEXT_BUTTON}>
          {words.allCopies}
          <Icon name="chevronRight" size={16} />
        </Link>
      </p>
    </>
  );
}

/** The paragraph, or the change, that stands first under `under`, unless none of them is on the screen yet. */
function atTop(text: HTMLElement, under: number): { block: HTMLElement; row: number; top: number } | null {
  const blocks = [...text.querySelectorAll<HTMLElement>(":scope > .law-block, [data-change]")];
  const row = blocks.findIndex((block) => block.getBoundingClientRect().bottom > under + 12);
  const block = blocks[row],
    top = block?.getBoundingClientRect().top ?? 0;
  return block && top < window.innerHeight ? { block, row, top } : null;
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
  useRetrying(state === "failed", onMore);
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

const BAR_BUTTON = "press inline-flex min-h-11 items-center justify-center gap-1 whitespace-nowrap rounded-full px-2 text-[15px] font-semibold text-accent";

/** Null on a page whose document has no text here. */
export function TextSection({ url, text, className }: { url: string; text: LawText | "unread" | null; className?: string }) {
  const { words, day, to } = useLawView();
  const { busy, again } = useMending(text === "unread");
  const full = useFullText();
  const [ref, near] = useNear<HTMLDivElement>();
  const names = useLanguageWords(full?.text.languages ?? []);
  const box = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  /** The paragraphs of the text, as far as any language of it is here: they are the same in all. */
  const paragraphs = useRef<readonly TextBlock[]>([]);
  /** The paragraph the reader left for what changed, and the change they were shown there. */
  const left = useRef<{ at: Place; change: number } | null>(null);
  const { view, drawn, pair, found, read, streamOf } = full ?? {};
  const shown = full?.text.languages.find(({ id }) => id === drawn);
  const needed = drawn === "both" ? pair : shown ? [shown] : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: reads once the reader comes near, and again for another view.
  useEffect(() => {
    if (near) for (const language of needed ?? []) read?.(language);
  }, [near, drawn]);
  // A quotation led here.
  useEffect(() => {
    const block = found && document.getElementById(blockId(found.block));
    if (!block) return;
    const words = found.quote ? wordsIn(block, found.quote) : [];
    // An article can be taller than the screen: its quoted words are what comes into view.
    goTo(words[0] ?? block, { center: true });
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
          <button type="button" data-waiting={busy} onClick={again} className={`waiting ${TEXT_BUTTON}`}>
            {words.retry}
          </button>
        </p>
      </Section>
    );
  if (!full || !text || !view || !drawn || !streamOf) return null;
  const { languages, older, gone, changes, compare, policy } = text;
  const main = drawn === "both" ? pair![0] : shown;
  const stream = main && streamOf(main.id);
  const other = drawn === "both" ? pair![1] : null;
  const beside = other && new Map(streamOf(other.id).rows.map((block) => [block.block_id, block]));
  const contents = stream ? contentsOf(stream.rows) : [];
  const options: Array<[string, string]> = languages.map((language) => [language.id, names.short(language)]);
  if (pair) options.push(["both", words.sideBySide]);
  if (changes || compare) options.push(["changes", words.changedText]);
  paragraphs.current = languages.map(({ id }) => streamOf(id).rows).reduce((most, rows) => (rows.length > most.length ? rows : most));
  const foot = () => bar.current!.getBoundingClientRect().bottom;
  /** The paragraph being read; among the changes, the one they were met from, or the one that holds the change gone on to. */
  const place = (): Place | null => {
    const at = atTop(box.current!, foot());
    if (!at) return null;
    if (drawn === "changes") {
      if (left.current?.change === at.row) return left.current.at;
      const row = rowOf(paragraphs.current, Number(at.block.dataset.change));
      return row < 0 ? null : { id: paragraphs.current[row]!.block_id, row, top: at.top };
    }
    return { id: paragraphs.current[at.row]!.block_id, row: at.row, top: at.top };
  };
  const turn = (change: () => void) => {
    const text = box.current!,
      at = place(),
      under = foot(),
      stuck = text.getBoundingClientRect().top < under - 1;
    text.style.minHeight = "";
    flushSync(change);
    const changed = [...text.querySelectorAll<HTMLElement>("[data-change]")];
    let target: Element | null = null,
      top = at?.top ?? under;
    if (at && changed.length) {
      const article = articleAt(paragraphs.current, at.row) ?? 0;
      target = changed.find(({ dataset }) => Number(dataset.change) >= article) ?? null;
      top = Math.max(top, under);
    } else if (at) for (let row = at.row; row >= 0 && !target; row--) target = document.getElementById(blockId(paragraphs.current[row]!.block_id));
    // Until it stands at the top of the screen, it is the switch itself that stays where it is, for the next press.
    const moved = !stuck ? foot() - under : target ? target.getBoundingClientRect().top - top : text.getBoundingClientRect().top - under;
    const to = window.scrollY + moved;
    // A shorter text ends the page sooner: the switch stays under the finger all the same.
    const short = to + window.innerHeight - document.documentElement.scrollHeight;
    if (short > 0) text.style.minHeight = `${text.offsetHeight + short}px`;
    window.scrollTo({ top: to, behavior: "instant" });
    left.current = at && changed.length ? { at, change: atTop(text, under)?.row ?? 0 } : null;
    arrive(text.parentElement);
  };
  const jump = (id: string) => {
    const block = document.getElementById(blockId(id))!;
    goTo(block);
    point(block);
    block.focus({ preventScroll: true });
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
        {(options.length > 1 || contents.length > 2 || found) && (
          <div ref={bar} className="law-text-bar">
            {options.length > 1 && (
              <Choice
                label={words.textViews}
                value={view}
                options={options}
                onChange={(next) => full.open(next, options.find(([value]) => value === next)![1], { place, turn })}
              />
            )}
            <div className="ml-auto flex shrink-0 items-center gap-1">
              {found && (
                <button type="button" aria-label={words.backToQuote} onClick={full.back} className={`fade-in ${BAR_BUTTON}`}>
                  <Icon name="arrowUp" size={16} />
                  <span className="lg:hidden">{words.backShort}</span>
                  <span className="hidden lg:inline">{words.backToQuote}</span>
                </button>
              )}
              {contents.length > 2 && (
                // A phone has room for one of the two.
                <div className={found ? "hidden lg:block" : undefined}>
                  <Menu
                    label={words.contents}
                    className={`${BAR_BUTTON} max-lg:w-11`}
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
        <div data-waiting={view !== drawn} className="waiting">
          <div ref={box} className="law-text" data-both={other ? "" : undefined}>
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
                    for (const language of needed ?? []) full.read(language);
                  }}
                />
              </>
            ) : (
              <ChangedText policy={policy} first={changes} />
            )}
          </div>
        </div>
      </div>
    </Section>
  );
}
