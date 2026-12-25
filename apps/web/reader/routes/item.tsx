// The article page (TASK-0901), read from the public v3 detail (/api/v3/items/:id) on the server. The text itself is
// never in the server HTML (TASK-0673): the browser reads it from the site's own reading answer under the site's
// full-text permission (item/body.ts). /items/:id shows the Chinese reading, /items/:id/original the original; both are
// this module.
// The other sources of the report, the event's coverage and follow-ups and a social post's parts are TASK-0902
// (item/related.tsx, item/post.tsx); sharing, the outline, the phone's toolbar and sheet and the reading face are
// TASK-0903 (item/tools.tsx, item/outline.tsx).
import { useEffect, useState } from "react";
import { data, isRouteErrorResponse, useLocation, useParams, useRevalidator, useRouteError } from "react-router";
import type { z } from "zod";
import { SITE } from "@amp/industry/site";
import { V3ItemDetail } from "@amp/contracts/http/v3";
import { readerPageHeaders } from "../../app/lib/api.server.ts";
import { feedbackPath } from "../../app/lib/feedback-origin.ts";
import { dateFormatFor, fullDateTime, newsSourceDate } from "../../app/lib/format.ts";
import { markRead } from "../../app/lib/local-state.ts";
import { useNotAPageView } from "../../app/lib/visit-beacon.ts";
import { fill, type Locale, localeOf, localizedPath, scopeLabel, wordsFor } from "../i18n/locale.ts";
import { ArticleBody } from "../item/ArticleBody.tsx";
import { readText, sitePath, type TextAt, translationSeen, useBodyText, useTranslationArrival } from "../item/body.ts";
import { Outline, OutlineRows } from "../item/outline.tsx";
import {
  ArticleLayout,
  Attribution,
  BodyPending,
  type Credit,
  LanguageSwitch,
  Licence,
  RailSection,
  ReadingProgress,
  ScoreLabel,
  SelectedBadge,
} from "../item/parts.tsx";
import { KeepReading } from "../item/place.ts";
import { PostAuthor, PostMedia, QuotedPost } from "../item/post.tsx";
import { readingView } from "../item/reading.ts";
import { GroupSources, RelatedCoverage, StoryFollowups, When } from "../item/related.tsx";
import { PhoneBar, ReaderToolbar, ReadingFaceRow, ReadingFaceToggle, SharePoster } from "../item/tools.tsx";
import { momentOf } from "../item/when.ts";
import { type ItemWords, itemWords, jurisdictionLabel, tagLabel } from "../item/words.ts";
import { readSite } from "../lib/api.server.ts";
import { breadcrumbLd, pageMeta, siteAddress, titled } from "../lib/meta.ts";
import { useCurrentPart } from "../lib/scroll.ts";
import { BackButton } from "../parts/back.tsx";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { KeepMark } from "../parts/keep.tsx";
import { Link } from "../parts/link.tsx";
import { ACTION } from "../parts/phone-actions.tsx";
import { MoreSheet, ShareMenu, shareWords } from "../parts/share.tsx";
import { Sheet } from "../parts/sheet.tsx";
import { useSay } from "../parts/toast.tsx";
import { Icon } from "../shell/icons.tsx";
import { unreached, useMending } from "../shell/Offline.tsx";
import type { Route } from "./+types/item";

type Item = Omit<z.infer<typeof V3ItemDetail>, "content_version" | "generated_at">;

/** /items/:id/original: the original reading; any other address of this module is the Chinese one. */
const isOriginal = (pathname: string) => /\/original\/?$/.test(pathname);

export async function loader({ params, request }: Route.LoaderArgs) {
  const { body } = await readSite(request, `/api/v3/items/${encodeURIComponent(params.id)}`, V3ItemDetail);
  // The answer's stamp (when it was read, which content version) is not the article: left out, the same article
  // renders the same page, so its inline data and their hashes in the page's security policy stay put (TASK-0672).
  const { content_version: _version, generated_at: _read, ...item } = body;
  // The HTML may be shared briefly (TASK-0672); its data is read fresh. v3 answers no-store, which is about the API's
  // own answer, not the page: the old page sets the same headers without passing the API's on.
  return data({ item, base: siteAddress() }, { headers: readerPageHeaders() });
}

export function headers({ loaderHeaders }: Route.HeadersArgs) {
  return loaderHeaders;
}

/**
 * The title and guide in the page's language: the English copy on the English interface when there is one (TASK-0595).
 * A report without a guide shows the source's permitted excerpt in its place, as the old page did, marked as the
 * source's words rather than an AI guide (TASK-0911).
 */
function readerCopy(item: Pick<Item, "title" | "guide" | "english" | "source_excerpt">, locale: Locale) {
  const copy = locale === "en" ? item.english : null;
  const guide = copy?.summary ?? (item.guide || null);
  return { title: copy?.title ?? item.title, summary: guide ?? item.source_excerpt, excerpt: !guide && !!item.source_excerpt };
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  // What is said in its stead names itself (ErrorBoundary).
  if (!loaderData) return [];
  const locale = localeOf(location.pathname);
  const { item, base } = loaderData;
  const copy = readerCopy(item, locale);
  const path = `/items/${item.id}`;
  return pageMeta({
    base,
    locale,
    title: copy.title,
    description: copy.summary,
    path,
    image: `/og/items/${item.id}.png`,
    type: "article",
    noindex: !item.indexable,
    // The old page's trail, in Chinese on both interfaces as before.
    jsonLd: breadcrumbLd(base, [
      { name: SITE.name, path: "/" },
      { name: item.featured ? "精选" : "全部动态", path: item.featured ? "/" : "/all" },
      { name: copy.title, path },
    ]),
  });
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * The source credit as the old page reads it: the site always credits at least the source itself
 * (packages/backend/src/publication/reader-context.ts readerAttribution), which v3 carries as `attributions`. When
 * that one publisher is the source, its name links to it and the credit line is left out (soleCredit).
 */
function creditOf(item: Item): { credit: Credit; sole: { name: string; url: string } | null } {
  const publishers = item.attributions;
  const sole = publishers.length === 1 && publishers[0]!.name.trim() === item.publisher.name.trim() ? publishers[0]! : null;
  return { credit: { publishers, license: item.license, notice: item.notice, legalUrl: item.legal_url }, sole };
}

/** The articles shown in this tab: one of them that is gone has been taken down, it was not a wrong address. */
const shown = new Set<string>();

/** The source's own date, with "发布时间" in the page's language (other meanings keep their recorded label). */
function sourceDateOf(item: Item, words: ItemWords) {
  const date = newsSourceDate(item.published_time);
  return date ? { ...date, label: date.label === "发布时间" ? words.published : date.label } : null;
}

const OUT = { target: "_blank", rel: "noopener noreferrer" } as const;
/** Facts with a dot between two of them; the dot that would open a line is cut off with the row's edge. */
const FACTS =
  "-ml-4 flex min-w-0 flex-wrap [clip-path:inset(-12px_-12px_-12px_16px)] *:relative *:min-w-0 *:pl-4 *:before:absolute *:before:left-1.5 *:before:content-['·']";
const FOOT_HEADING = "text-[17px] font-semibold leading-6";
const FOOT_ROW = "press-row -mx-3 block rounded-control px-3 py-[11px] text-[15px] leading-[22px] text-ink hover:text-accent";

export default function ItemPage({ loaderData }: Route.ComponentProps) {
  const { item, base } = loaderData;
  const { pathname, search } = useLocation();
  const locale = localeOf(pathname);
  const words = itemWords(locale);
  const df = dateFormatFor(locale === "en");
  const original = isOriginal(pathname);
  const textAt = (other: boolean): TextAt | null => {
    const view = readingView(item.reading_page, other, !!item.social_post);
    // The browser reads the site's answer for the body, and for a quoted post's text, which v3 leaves out.
    if (!view.deferred && !item.social_post?.quoted) return null;
    const path = sitePath(item.id, other);
    const key = `${item.id}:${item.revision}:${path}:${view.body?.zh ? "zh" : "-"}:${view.body?.complete === true}`;
    return { path, revision: item.revision, key, lang: view.bodyLanguage };
  };
  const view = readingView(item.reading_page, original, !!item.social_post);
  const at = textAt(original);
  const { text, state: bodyState, late, busy, retry } = useBodyText(at, item.id);
  useEffect(() => {
    markRead(item.id);
    shown.add(item.id);
  }, [item.id]);

  const copy = readerCopy(item, locale);
  const lang = view.bodyLanguage;
  // The text on the page: the one of this address, or until that is there the one shown before it.
  const bodyHtml = text?.lang === "zh" ? (text.body?.zh ?? text.body?.original) : (text?.body?.original ?? text?.body?.zh);
  const bodyLoading = view.deferred && !text && bodyState !== "ready";
  const stale = !!bodyHtml && bodyState !== "ready";
  // Before this address's text is there the page knows which kinds it holds; after, the text's own answer.
  const body = (bodyState === "ready" && text?.body) || view.body;
  // A foreign article whose Chinese translation is still being made opens on its original text (TASK-0569).
  const translationPending = view.readingState === "pending" && lang === "original" && !!(body?.original || view.body?.original) && body?.zhKind !== "original";
  const partialTranslation = lang === "zh" && body?.zhKind === "translation" && !body.complete;
  const translationHere = useTranslationArrival(
    at?.path ?? null,
    translationPending || partialTranslation,
    translationSeen(view.readingState ?? "", body?.complete),
  );
  const { revalidate, state: revalidating } = useRevalidator();
  const readTranslation = () => void revalidate();
  const say = useSay();
  const arrivedWords = translationPending ? words.translationReady : words.translationWhole;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, as the translation comes.
  useEffect(() => {
    if (!translationHere) return;
    const top = document.querySelector("#article-body .prose")?.getBoundingClientRect().top;
    // Who has not begun to read gets it at once; who is reading decides.
    if (top === undefined || top > window.innerHeight / 2) readTranslation();
    else say(arrivedWords, { action: { label: words.readTranslation, act: readTranslation } });
  }, [translationHere]);

  const chineseOriginal = body?.zhKind === "original";
  const shownLang = text?.lang ?? lang;
  const bodyLabel = !body
    ? words.quote
    : chineseOriginal || shownLang === "original"
      ? words.bodyOriginal
      : (text?.body ?? body).zhKind === "translation"
        ? words.bodyTranslated
        : words.body;
  const sourceDate = sourceDateOf(item, words);
  const publishedIso = sourceDate && !sourceDate.dateOnly ? sourceDate.dateTime : null;
  const summaryOnly = item.reading_page.mode === "summary_only";
  const { credit, sole } = creditOf(item);
  // An English original's own title is the English title: not repeated under it. v3 gives the title when the source
  // has none of its own, which is the same title and so not shown.
  const originalTitle = item.original_title !== item.title && item.original_title !== copy.title ? item.original_title : null;
  const publicSince = item.first_public_basis === "live" ? item.first_public_at.utc : null;
  const related = item.related_stories.filter((s) => s.id !== item.story?.id);
  const to = (target: string) => localizedPath(target, locale);
  const relativeOrStated = (iso: string) => (Date.parse(iso) <= Date.now() ? df.relativeTime(iso) : words.asStated);
  const translated = view.hasTranslation || translationPending || !!originalTitle || copy.title !== item.title;
  const written = translated ? words.aiTranslated : (copy.summary && !copy.excerpt) || item.reason ? words.aiGuided : "";

  // The article's address in this page's language: what is shared from the English interface opens in English.
  const shareUrl = `${base}${to(`/items/${item.id}`)}`;
  const itemKey = `${item.id}:${item.revision}`;
  const [sheetState, setSheetState] = useState<{ key: string; view: "outline" | "more" | "poster" } | null>(null);
  const sheet = sheetState?.key === itemKey ? sheetState.view : null;
  const setSheet = (view: "outline" | "more" | "poster" | null) => setSheetState(view ? { key: itemKey, view } : null);
  const outlineEntries = text?.outline ?? [];
  const showOutline = outlineEntries.length >= 3;
  const [readingAnchor, goToSection] = useCurrentPart(
    outlineEntries.map((entry) => entry.id),
    showOutline && !!bodyHtml,
    text?.key,
  );
  const shared = { title: copy.title, url: shareUrl, onImage: () => setSheet("poster") };

  const list = item.featured ? "/" : "/all";
  const backButton = <BackButton to={list} name={scopeLabel(list, locale)} />;
  // Desktop actions head the right rail, one row as tall as 返回 at the head of the left one.
  const actions = (
    <div className="flex min-h-11 items-center gap-1">
      <a
        href={item.original_url}
        {...OUT}
        aria-label={words.openOriginal}
        className="press hit inline-flex h-9 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-line-strong bg-surface px-3 text-[15px] font-medium text-ink-2 hover:border-ink-4 hover:text-ink"
      >
        {words.openOriginalShort} <Icon name="external" size={14} />
      </a>
      {(bodyHtml || bodyLoading) && <ReadingFaceToggle words={words} />}
      <KeepMark type="item" id={item.id} size={36} />
      <ShareMenu small {...shared} />
    </div>
  );
  const verdict = (item.featured || item.score !== null) && (
    <div className="flex items-center gap-2">
      {item.featured && <SelectedBadge words={words} />}
      <ScoreLabel score={item.score} words={words} />
    </div>
  );
  const sourceName = (look: string) =>
    sole ? (
      <a href={sole.url} {...OUT} className={`hit font-semibold hover:text-accent hover:underline ${look}`}>
        {item.publisher.name}
      </a>
    ) : (
      <span className={`font-semibold ${look}`}>{item.publisher.name}</span>
    );

  // Rails: the piece's facts on the left (wide screens), the editor's notes on the right.
  const when = sourceDate ?? { dateTime: item.discovered_at, text: fullDateTime(item.discovered_at), label: words.collected, dateOnly: false };
  const facts = (
    <RailSection title={words.source}>
      <div className="text-[15px] leading-[22px]">{sourceName("text-ink")}</div>
      <div className="mt-1 text-[13px] leading-5 text-ink-3">{item.author ?? hostOf(item.original_url)}</div>
      <div className="mt-3 text-[13px] leading-[18px] text-ink-4">
        {when.label}
        {when.dateOnly ? "" : words.beijingTime}
      </div>
      <time dateTime={when.dateTime} className="num mt-0.5 block text-[13px] leading-[18px] text-ink-2">
        {when.text}
      </time>
      {publishedIso && (
        <div className="mt-0.5 text-[13px] leading-[18px] text-ink-4" suppressHydrationWarning>
          {relativeOrStated(publishedIso)}
        </div>
      )}
    </RailSection>
  );
  const outline = showOutline && (
    <RailSection title={words.contents}>
      <Outline entries={outlineEntries} at={readingAnchor} onChoose={goToSection} label={words.contents} />
    </RailSection>
  );
  const notes = (
    <>
      {item.reason && !summaryOnly ? (
        <RailSection title={words.reason}>
          {verdict && <div className="mb-3">{verdict}</div>}
          <p className="text-[15px] leading-[26px] text-ink-2">{item.reason}</p>
        </RailSection>
      ) : (
        verdict && <section className="border-t border-line pt-3.5">{verdict}</section>
      )}
      {item.tags.length > 0 && <RailSection title={words.tags}>{tagLinks(8)}</RailSection>}
    </>
  );
  function tagLinks(most: number) {
    return (
      <div className="flex flex-wrap gap-2">
        {item.tags.slice(0, most).map((tag) => (
          <Link key={tag} to={to(`/all?tag=${encodeURIComponent(tag)}`)} className="chip hit">
            #{tagLabel(tag, locale)}
          </Link>
        ))}
      </div>
    );
  }
  const languages = view.hasTranslation && (
    <LanguageSwitch
      label={body ? words.bodyLanguage : words.quoteLanguage}
      active={lang}
      options={[false, true].map((other) => ({
        key: other ? "original" : "zh",
        label: other ? words.original : body ? words.chineseTranslation : words.chinese,
        to: to(`/items/${item.id}${other ? "/original" : ""}`),
        onPress: () => {
          const next = other === original ? null : textAt(other);
          if (next) readText(next).catch(() => {});
        },
      }))}
    />
  );
  const note = "mb-5 rounded-control bg-bg-sunk px-3 py-2 text-[15px] leading-[22px] text-ink-3";
  const inlineAction = `${TEXT_BUTTON} -my-2.5 ml-2 waiting`;
  const arrivedNote = (
    <p data-translation-pending="" className={note}>
      {arrivedWords}
      <button type="button" onClick={readTranslation} data-waiting={revalidating !== "idle"} className={inlineAction}>
        {words.readTranslation}
      </button>
    </p>
  );

  return (
    <div className="mx-auto max-w-[var(--page-max-reading)] pb-8">
      {text && bodyHtml && <ReadingProgress of={text.key} />}

      <PhoneBar back={backButton} moreLabel={shareWords(locale).more} onMore={() => setSheet("more")} locale={locale} />

      <ArticleLayout
        left={
          <>
            {backButton}
            {facts}
            {outline}
          </>
        }
        head={actions}
        right={
          <>
            {notes}
            <div className="space-y-8 2xl:hidden">{outline}</div>
          </>
        }
      >
        <div className="hidden lg:block 2xl:hidden">{backButton}</div>
        <article className="pb-6 pt-6 lg:pt-2 2xl:pt-1">
          {item.manual_revision_label && <p className="mb-3 text-[13px] leading-[18px] text-ink-3">{item.manual_revision_label}</p>}
          <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[15px] leading-[22px] text-ink-3 2xl:hidden">
            <div className={FACTS}>
              <span>{sourceName("text-ink-2")}</span>
              {item.author && <span>{item.author}</span>}
              <span>
                <When date={sourceDate} collected={item.discovered_at} words={words} locale={locale} />
              </span>
              {publishedIso && <span suppressHydrationWarning>{relativeOrStated(publishedIso)}</span>}
            </div>
            {verdict && <div className="lg:hidden">{verdict}</div>}
          </div>
          <h1 className="text-balance break-words text-[34px] font-bold leading-[43px] text-ink">{copy.title}</h1>
          {originalTitle && <p className="mt-2.5 text-[15px] leading-6 text-ink-4">{originalTitle}</p>}
          {item.social_post && <PostAuthor post={item.social_post} words={words} />}
          {copy.summary && (
            <section className="mt-6 xl:mt-7">
              <div className="mb-2 text-[13px] font-semibold leading-[18px] text-accent">
                {copy.excerpt ? words.sourceExcerpt : summaryOnly ? words.summary : words.aiGuide}
              </div>
              <p className="reading-serif max-w-[38em] text-[17px] leading-[1.75] text-ink">{copy.summary}</p>
            </section>
          )}

          {item.reason && !summaryOnly && (
            <section className="mt-6 border-t border-line pt-4 lg:hidden">
              <div className="mb-1 text-[13px] font-semibold leading-[18px] text-ink-3">{words.reason}</div>
              <p className="text-[15px] leading-[26px] text-ink-2">{item.reason}</p>
            </section>
          )}

          <GroupSources item={item} words={words} locale={locale} />

          {!bodyHtml && !bodyLoading && (
            <section className="mt-7 rounded-control bg-bg-sunk px-4 pb-1.5 pt-3 text-[15px] leading-[22px] text-ink-3" aria-label={words.bodyStatus}>
              {(([title, said]) => (
                <>
                  <h2 className="font-semibold">{title}</h2>
                  <p className="mt-1">{said}</p>
                </>
              ))(
                view.readingState === "pending"
                  ? [words.bodyPendingTitle, words.bodyPendingText]
                  : view.readingState === "restricted" || summaryOnly
                    ? [words.guideOnlyTitle, words.guideOnlyText]
                    : [words.noBodyTitle, words.noBodyText],
              )}
              <a href={item.original_url} {...OUT} className={TEXT_BUTTON}>
                {words.openOriginal}
              </a>
            </section>
          )}

          {((body && (bodyHtml || bodyLoading)) || (item.social_post && view.hasTranslation)) && (
            <section id="article-body" className="mt-8 scroll-mt-16 border-t border-line pt-4">
              <div className="mb-5 flex min-h-11 items-center justify-between gap-3">
                <span className="text-[13px] leading-[18px] text-ink-4">{bodyLabel}</span>
                {languages}
              </div>
              {partialTranslation && bodyState === "ready" && (translationHere ? arrivedNote : <p className={note}>{words.incompleteTranslation}</p>)}
              {translationPending &&
                (translationHere ? (
                  arrivedNote
                ) : (
                  <p data-translation-pending="" className={note}>
                    {words.translationPending}
                  </p>
                ))}
              {stale && bodyState === "failed" && (
                <p role="status" className={note}>
                  {lang === "original" ? words.originalFailed : words.translationFailed}
                  <button type="button" onClick={retry} data-waiting={busy} className={inlineAction}>
                    {words.retry}
                  </button>
                </p>
              )}
              {bodyLoading && <BodyPending state={bodyState} busy={busy} original={item.original_url} onRetry={retry} words={words} />}
              {text && bodyHtml && (
                <KeepReading of={text.key}>
                  <div className="waiting" data-waiting={stale && bodyState === "loading"}>
                    <ArticleBody key={text.key} html={bodyHtml} late={late} words={words} />
                  </div>
                </KeepReading>
              )}
            </section>
          )}

          {item.social_post && <PostMedia key={itemKey} media={item.social_post.media} href={item.original_url} words={words} />}
          {item.social_post?.quoted && text?.quoted && <QuotedPost quoted={item.social_post.quoted} text={text.quoted} language={shownLang} words={words} />}

          <aside
            id="article-source"
            data-body-notice=""
            aria-label={words.noticeLabel}
            className="mt-8 scroll-mt-16 border-t border-line pt-4 text-[13px] leading-[22px] text-ink-3"
          >
            <p className="break-words">
              {words.sourceColon}
              {item.publisher.name}
              {fill(words.inBrackets, { value: hostOf(item.original_url) })}
              {item.author && ` · ${words.authorColon}${item.author}`}
              {publicSince && (
                <>
                  {" · "}
                  <time dateTime={publicSince} className="num" suppressHydrationWarning>
                    {fill(words.publicAt, { time: momentOf(publicSince, locale) })}
                  </time>
                </>
              )}
            </p>
            <p>
              {fill(written, { revised: item.manual_revision_label ? words.revised : "" })}
              {words.copyright}
            </p>
            <Attribution value={credit} publishers={!sole} words={words} />
            <Licence value={credit} words={words} />
            <div className="mt-1 flex flex-wrap gap-x-5">
              <a href={item.original_url} {...OUT} className={TEXT_BUTTON}>
                {words.openOriginal} <Icon name="external" size={14} />
              </a>
              <Link to={to(feedbackPath(pathname, search))} className={TEXT_BUTTON}>
                {shareWords(locale).report}
              </Link>
            </div>
          </aside>

          <RelatedCoverage item={item} words={words} locale={locale} />
          {item.company_notes.length > 0 && (
            <section className="mt-8 border-t border-line pt-4" aria-label={words.companies}>
              <h2 className={FOOT_HEADING}>{words.companies}</h2>
              <ul className="mt-3 space-y-4">
                {item.company_notes.map((company) => (
                  <li key={`${company.name_zh ?? ""}:${company.original_name}`}>
                    <h3 className="text-[15px] font-semibold leading-[22px]">
                      {company.name_zh}
                      {company.original_name !== (company.name_zh ?? "") ? fill(words.inBrackets, { value: company.original_name }) : ""}
                    </h3>
                    {company.description && <p className="mt-1 text-[15px] leading-6 text-ink-3">{company.description}</p>}
                    <p className="mt-1 flex flex-wrap gap-x-3 text-[13px] leading-[22px] text-ink-4">
                      {words.dataSource}
                      {company.sources.map((source) => (
                        <a key={source.url} href={source.url} {...OUT} className="hit text-accent">
                          {source.name}
                        </a>
                      ))}
                    </p>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {item.related_policies.length > 0 && (
            <section className="mt-8 border-t border-line pt-4" aria-label={words.relatedPolicies}>
              <h2 className={`${FOOT_HEADING} mb-1`}>{words.relatedPolicies}</h2>
              <ul>
                {item.related_policies.map((policy) => (
                  <li key={policy.id}>
                    <Link to={to(`/policies/${encodeURIComponent(policy.id)}`)} className={FOOT_ROW}>
                      {policy.title}
                      {(policy.jurisdiction || policy.document_number) && (
                        <span className="mt-0.5 block text-[13px] leading-[18px] text-ink-4">
                          {[policy.jurisdiction && jurisdictionLabel(policy.jurisdiction, locale), policy.document_number].filter(Boolean).join(" · ")}
                        </span>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {item.tags.length > 0 && <div className="mt-6 lg:hidden">{tagLinks(6)}</div>}

          <StoryFollowups item={item} words={words} locale={locale} />

          {related.length > 0 && (
            <section className="mt-8 border-t border-line pt-4">
              <h2 className={`${FOOT_HEADING} mb-1`}>{words.relatedStories}</h2>
              <ul>
                {related.map((s) => (
                  <li key={s.id}>
                    <Link to={to(`/story/${s.id}`)} className={FOOT_ROW}>
                      {s.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </article>
      </ArticleLayout>
      <ReaderToolbar
        id={item.id}
        originalUrl={item.original_url}
        onOutline={showOutline ? () => setSheet("outline") : undefined}
        pending={bodyLoading}
        words={words}
        {...shared}
      />
      <MoreSheet open={sheet === "more"} onClose={() => setSheet(null)} {...shared}>
        {(bodyHtml || bodyLoading) && <ReadingFaceRow words={words} />}
      </MoreSheet>
      <Sheet open={sheet === "poster"} onClose={() => setSheet(null)} title={shareWords(locale).shareImage}>
        <SharePoster key={itemKey} id={item.id} title={item.title} words={words} />
      </Sheet>
      <Sheet open={sheet === "outline"} onClose={() => setSheet(null)} title={words.articleContents}>
        <OutlineRows
          entries={outlineEntries}
          at={readingAnchor}
          words={words}
          onChoose={(id) => {
            setSheet(null);
            // Once the page scrolls again.
            requestAnimationFrame(() => goToSection(id));
          }}
        />
      </Sheet>
    </div>
  );
}

/**
 * An article that is not there. One that this reader had open was taken down, and is not a wrong address; what could not
 * be reached comes back by itself.
 */
export function ErrorBoundary() {
  const error = useRouteError();
  const { id = "" } = useParams();
  const { pathname, search } = useLocation();
  useNotAPageView();
  const locale = localeOf(pathname);
  const words = itemWords(locale);
  const site = wordsFor(locale);
  const cut = unreached(error);
  const { busy, again } = useMending(cut);
  const gone = isRouteErrorResponse(error) && (error.status === 404 || error.status === 410);
  const [title, said] = gone
    ? shown.has(id)
      ? [words.withdrawn, words.withdrawnText]
      : [site.notFound, site.notFoundBody]
    : cut
      ? [site.unreached, site.unreachedBody]
      : [site.unavailable, site.unavailableBody];
  return (
    <div className="fade-in mx-auto max-w-[520px] px-2 py-14 text-center lg:py-24">
      <title>{titled(title)}</title>
      <meta name="robots" content="noindex" />
      <h1 className="text-[22px] font-bold leading-[30px]">{title}</h1>
      <p className="mt-2 text-[15px] leading-6 text-ink-3">{said}</p>
      <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
        {gone ? (
          shown.has(id) && <BackButton to="/all" name={scopeLabel("/all", locale)} className="!mx-0 min-h-12 px-5 text-[17px]" />
        ) : (
          // The same address read afresh: it works before the page's scripts do, and whatever they were holding is dropped.
          <a
            href={pathname + search}
            onClick={(event) => {
              if (!cut) return;
              event.preventDefault();
              again();
            }}
            data-waiting={busy}
            className={`${ACTION} waiting bg-accent text-accent-contrast`}
          >
            {site.retry}
          </a>
        )}
        <Link reloadDocument to={localizedPath("/", locale)} className={`${ACTION} bg-surface text-ink shadow-[var(--shadow-card)]`}>
          {site.home}
        </Link>
      </div>
    </div>
  );
}
