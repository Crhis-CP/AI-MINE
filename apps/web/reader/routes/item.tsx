// The rewritten article page (TASK-0901): the old page's layout and words (app/routes/item.tsx), read from the public
// v3 detail (/api/v3/items/:id) on the server. The text itself is never in the server HTML (TASK-0673): the browser
// reads it from the site's own reading answer under the site's full-text permission (item/body.ts), as the old page
// does. /items/:id shows the Chinese reading, /items/:id/original the original; both are this module.
// The other sources of the report, the event's coverage and follow-ups and a social post's parts are TASK-0902
// (item/related.tsx, item/post.tsx); sharing, the outline, the phone's toolbar and sheet and the reading face are
// TASK-0903 (item/tools.tsx).
import { useEffect, useState } from "react";
import { data, Link, useLocation, useNavigate } from "react-router";
import type { z } from "zod";
import { SITE } from "@amp/industry/site";
import { V3ItemDetail } from "@amp/contracts/http/v3";
import { readerPageHeaders } from "../../app/lib/api.server.ts";
import { feedbackPath } from "../../app/lib/feedback-origin.ts";
import { dateFormatFor, fullDateTime, newsSourceDate } from "../../app/lib/format.ts";
import { markRead } from "../../app/lib/local-state.ts";
import { fill, type Locale, localeOf, localizedPath, wordsFor } from "../i18n/locale.ts";
import { ArticleBody } from "../item/ArticleBody.tsx";
import { sitePath, translationSeen, useBodyText, useTranslationArrival } from "../item/body.ts";
import {
  ArticleLayout,
  Attribution,
  BodyNotice,
  BodyPending,
  type Credit,
  LanguageSwitch,
  RailSection,
  ReadingProgress,
  ScoreLabel,
  SelectedBadge,
  StarButton,
} from "../item/parts.tsx";
import { PostAuthor, PostMedia, QuotedPost } from "../item/post.tsx";
import { readingView } from "../item/reading.ts";
import { GroupSources, RelatedCoverage, StoryFollowups } from "../item/related.tsx";
import { Menu, MenuItem, ReaderToolbar, ReadingFaceToggle, SharePoster, Sheet, shareOrCopy, useCurrentSection } from "../item/tools.tsx";
import { type ItemWords, itemWords, jurisdictionLabel, tagLabel } from "../item/words.ts";
import { readSite } from "../lib/api.server.ts";
import { breadcrumbLd, pageMeta, siteAddress, titled } from "../lib/meta.ts";
import { ThemeToggle } from "../shell/ThemeToggle.tsx";
import { Icon } from "../shell/icons.tsx";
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
  const locale = localeOf(location.pathname);
  if (!loaderData) return [{ title: titled(itemWords(locale).notFound) }, { name: "robots", content: "noindex" }];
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

/** Whether the page before this one in the tab is one of the site's own (a page load from it, not a direct visit). */
function cameFromSite() {
  try {
    return window.history.length > 1 && !!document.referrer && new URL(document.referrer).origin === window.location.origin;
  } catch {
    return false;
  }
}

/** The source's own date, with "发布时间" in the page's language (other meanings keep their recorded label). */
function sourceDateOf(item: Item, words: ItemWords) {
  const date = newsSourceDate(item.published_time);
  return date ? { ...date, label: date.label === "发布时间" ? words.published : date.label } : null;
}

export default function ItemPage({ loaderData }: Route.ComponentProps) {
  const { item, base } = loaderData;
  const { pathname, search } = useLocation();
  const locale = localeOf(pathname);
  const words = itemWords(locale);
  const shellWords = wordsFor(locale);
  const df = dateFormatFor(locale === "en");
  const navigate = useNavigate();
  const original = isOriginal(pathname);
  const view = readingView(item.reading_page, original, !!item.social_post);
  // The browser reads the site's answer for the body, and for a quoted post's text, which v3 leaves out.
  const path = view.deferred || item.social_post?.quoted ? sitePath(item.id, original) : null;
  // What the page's data says the text is: a translation made or finished while the page is open changes it (TASK-0769).
  const key = path ? `${item.id}:${item.revision}:${path}:${view.body?.zh ? "zh" : "-"}:${view.body?.complete === true}` : null;
  const { text, state: bodyState, retry } = useBodyText(path, item.revision, key);
  const bodyLoading = view.deferred && bodyState !== "ready";
  useEffect(() => {
    markRead(item.id);
  }, [item.id]);

  const copy = readerCopy(item, locale);
  const lang = view.bodyLanguage;
  // Before the text arrives the page knows which kinds it holds; after, the text's own answer.
  const body = text?.body ?? (view.body ? { zh: null, original: null, zhKind: view.body.zhKind, complete: view.body.complete } : null);
  const bodyHtml = lang === "zh" ? (body?.zh ?? body?.original) : (body?.original ?? body?.zh);
  const hasOriginal = !!body?.original || !!view.body?.original;
  // A foreign article whose Chinese translation is still being made opens on its original text (TASK-0569).
  const translationPending = view.readingState === "pending" && lang === "original" && hasOriginal && body?.zhKind !== "original";
  const partialTranslation = lang === "zh" && body?.zhKind === "translation" && body.complete === false;
  useTranslationArrival(path, translationPending || partialTranslation, translationSeen(view.readingState ?? "", body?.complete));
  const chineseOriginal = body?.zhKind === "original";
  const bodyLabel = !body
    ? null
    : lang === "zh" && body.zhKind === "translation"
      ? words.bodyTranslated
      : lang === "original" || chineseOriginal
        ? words.bodyOriginal
        : words.body;
  const sourceDate = sourceDateOf(item, words);
  const publishedIso = sourceDate && !sourceDate.dateOnly ? sourceDate.dateTime : null;
  const summaryOnly = item.reading_page.mode === "summary_only";
  const { credit, sole } = creditOf(item);
  // An English original's own title is the English title: not repeated under it. v3 gives the title when the source
  // has none of its own, which is the same title and so not shown.
  const originalTitle = item.original_title !== item.title && item.original_title !== copy.title ? item.original_title : null;
  const firstPublicAt = item.first_public_basis === "live" ? item.first_public_at.utc : null;
  const related = item.related_stories.filter((s) => s.id !== item.story?.id);
  const to = (target: string) => localizedPath(target, locale);
  const relativeOrStated = (iso: string) => (Date.parse(iso) <= Date.now() ? df.relativeTime(iso) : words.asStated);

  // The article's address in this page's language: what is shared from the English interface opens in English.
  const shareUrl = `${base}${to(`/items/${item.id}`)}`;
  const [toast, setToast] = useState<string | null>(null);
  const itemKey = `${item.id}:${item.revision}`;
  const [sheetState, setSheetState] = useState<{ key: string; view: "outline" | "actions" | "poster" } | null>(null);
  const sheet = sheetState?.key === itemKey ? sheetState.view : null;
  const setSheet = (view: "outline" | "actions" | "poster" | null) => setSheetState(view ? { key: itemKey, view } : null);
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => setToast(null), 1600);
    return () => clearTimeout(timer);
  }, [toast]);
  const share = async () => {
    if ((await shareOrCopy(item.title, shareUrl)) === "copied") setToast(words.linkCopied);
  };
  const outlineEntries = text?.outline ?? [];
  const showOutline = outlineEntries.length >= 3;
  const [readingAnchor, goToSection] = useCurrentSection(
    outlineEntries.map((entry) => entry.id),
    showOutline && !!bodyHtml,
    itemKey,
  );

  const back = () => {
    if (window.history.state?.idx > 0) navigate(-1);
    // Opened from a page of the old reader, this page is a whole document of its own (reader-impl.ts leavesBuild):
    // its history starts here, but the reader came from the site's page before it, so go back to that one.
    else if (cameFromSite()) window.history.back();
    else navigate(to(item.featured ? "/" : "/all"));
  };
  const backButton = (
    <button
      type="button"
      onClick={back}
      className="-ml-1.5 inline-flex h-8 items-center gap-1.5 rounded-full px-1.5 text-[15px] text-ink-2 transition-colors hover:text-ink lg:text-[14px] lg:text-ink-3"
    >
      <Icon name="arrowLeft" size={16} /> {words.back}
    </button>
  );
  // Desktop actions head the right rail, one row as tall as 返回 at the head of the left one.
  const actions = (
    <div className="flex items-center gap-1">
      <a
        href={item.original_url}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-full border border-line-strong bg-surface px-3.5 text-[13.5px] font-medium text-ink-2 transition-colors hover:border-ink-4 hover:text-ink"
      >
        {words.openOriginal} <Icon name="external" size={13} />
      </a>
      <StarButton id={item.id} size={32} words={words} />
      {bodyHtml && <ReadingFaceToggle words={words} />}
      <Menu label={words.share} trigger={<Icon name="share" size={16} />}>
        {(close) => (
          <>
            <MenuItem
              icon={<Icon name="share" size={15} />}
              onSelect={() => {
                close();
                void share();
              }}
            >
              {words.shareLink}
            </MenuItem>
            <MenuItem
              icon={<Icon name="share" size={15} />}
              onSelect={() => {
                close();
                setSheet("poster");
              }}
            >
              {words.shareImage}
            </MenuItem>
            <MenuItem
              icon={<Icon name="copy" size={15} />}
              onSelect={async () => {
                close();
                try {
                  await navigator.clipboard.writeText(shareUrl);
                  setToast(words.linkCopied);
                } catch {
                  // The clipboard is unavailable: nothing to say beyond the menu closing, as on the old page.
                }
              }}
            >
              {words.copyLink}
            </MenuItem>
          </>
        )}
      </Menu>
    </div>
  );
  const verdict = (item.featured || item.score !== null) && (
    <div className="flex items-center gap-2">
      {item.featured && <SelectedBadge words={words} />}
      <ScoreLabel score={item.score} words={words} />
    </div>
  );
  const sourceName = sole ? (
    <a href={sole.url} target="_blank" rel="noopener noreferrer" className="font-semibold text-ink-2 hover:text-accent hover:underline">
      {item.publisher.name}
    </a>
  ) : (
    <span className="font-semibold text-ink-2">{item.publisher.name}</span>
  );

  // Rails: the piece's facts on the left (wide screens), the editor's notes on the right.
  const facts = (
    <RailSection title={words.source}>
      {sole ? (
        <a
          href={sole.url}
          target="_blank"
          rel="noopener noreferrer"
          className="block text-[15px] font-semibold leading-snug text-ink hover:text-accent hover:underline"
        >
          {item.publisher.name}
        </a>
      ) : (
        <div className="text-[15px] font-semibold leading-snug text-ink">{item.publisher.name}</div>
      )}
      <div className="mt-1 text-[13.5px] leading-relaxed text-ink-3">{item.author ?? hostOf(item.original_url)}</div>
      <div className="mt-3 text-[13px] text-ink-4">
        {sourceDate?.label ?? words.published}
        {sourceDate && !sourceDate.dateOnly ? words.beijingTime : ""}
      </div>
      {sourceDate ? (
        <>
          <time dateTime={sourceDate.dateTime} className="mono mt-0.5 block text-[13.5px] text-ink-2">
            {sourceDate.text}
          </time>
          {publishedIso && (
            <div className="mt-0.5 text-[13px] text-ink-4" suppressHydrationWarning>
              {relativeOrStated(publishedIso)}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="mt-0.5 text-[13.5px] text-ink-2">{words.unconfirmed}</div>
          <div className="mt-3 text-[13px] text-ink-4">{words.collected}</div>
          <time dateTime={item.discovered_at} className="mono mt-0.5 block text-[13.5px] text-ink-2">
            {fullDateTime(item.discovered_at)}
          </time>
        </>
      )}
    </RailSection>
  );
  const outline = showOutline && (
    <RailSection title={words.contents}>
      <nav aria-label={words.contents}>
        <ol className="-ml-px space-y-0.5 border-l border-line">
          {outlineEntries.map((o) => (
            <li key={o.id}>
              <a
                href={`#${o.id}`}
                aria-current={readingAnchor === o.id ? "location" : undefined}
                onClick={(event) => {
                  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
                  event.preventDefault();
                  goToSection(o.id);
                }}
                className={`-ml-px block border-l py-1 text-[13.5px] leading-snug transition-colors hover:border-accent hover:text-ink ${readingAnchor === o.id ? "border-accent text-accent" : "border-transparent text-ink-3"} ${o.level > 2 ? "pl-5" : "pl-3"}`}
              >
                {o.text}
              </a>
            </li>
          ))}
        </ol>
      </nav>
    </RailSection>
  );
  const notes = (
    <>
      {item.reason && !summaryOnly ? (
        <RailSection title={words.reason}>
          {verdict && <div className="mb-3">{verdict}</div>}
          <p className="text-[14.5px] leading-[1.8] text-ink-2">{item.reason}</p>
        </RailSection>
      ) : (
        verdict && <RailSection title={words.aiScore}>{verdict}</RailSection>
      )}
      {item.tags.length > 0 && (
        <RailSection title={words.tags}>
          <div className="flex flex-wrap gap-1.5">
            {item.tags.slice(0, 8).map((t) => (
              <Link key={t} to={to(`/all?tag=${encodeURIComponent(t)}`)} className="chip">
                #{tagLabel(t, locale)}
              </Link>
            ))}
          </div>
        </RailSection>
      )}
    </>
  );

  return (
    <div className="mx-auto max-w-[var(--page-max-reading)] pb-8">
      {body && <ReadingProgress />}

      <div
        data-phone-bar=""
        className="sticky top-0 z-30 -mx-4 flex h-12 items-center gap-1.5 border-b border-line-soft bg-bg/80 px-4 backdrop-blur-xl backdrop-saturate-150 lg:hidden"
      >
        {backButton}
        <span className="flex-1" />
        <ThemeToggle words={shellWords} compact />
        <button
          type="button"
          aria-label={words.moreActions}
          onClick={() => setSheet("actions")}
          className="grid size-10 place-items-center rounded-full text-ink-3"
        >
          <Icon name="menu" size={20} />
        </button>
      </div>

      <ArticleLayout
        left={
          <>
            {backButton}
            {facts}
            {outline}
          </>
        }
        right={
          <>
            {actions}
            {notes}
            <div className="space-y-8 2xl:hidden">{outline}</div>
          </>
        }
      >
        <div className="hidden lg:block 2xl:hidden">{backButton}</div>
        <article className="pb-6 pt-6 lg:pt-2 2xl:pt-1">
          {item.manual_revision_label && <p className="mb-3 text-[13px] text-ink-3">{item.manual_revision_label}</p>}
          <div className="mb-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[14px] text-ink-3 2xl:hidden">
            {sourceName}
            {item.author && <span>· {item.author}</span>}
            <span>·</span>
            {sourceDate ? (
              <>
                <time dateTime={sourceDate.dateTime} className="mono">
                  {sourceDate.text}
                </time>
                {publishedIso && <span suppressHydrationWarning>· {relativeOrStated(publishedIso)}</span>}
              </>
            ) : (
              <>
                <span>{words.unconfirmed}</span>
                <span>{words.dotCollected}</span>
                <time dateTime={item.discovered_at} className="mono">
                  {fullDateTime(item.discovered_at)}
                </time>
              </>
            )}
            {item.featured && (
              <span className="ml-1 lg:hidden">
                <SelectedBadge words={words} />
              </span>
            )}
            {item.score !== null && (
              <span className="ml-1 lg:hidden">
                <ScoreLabel score={item.score} words={words} />
              </span>
            )}
          </div>
          <h1 className="text-[26px] font-bold leading-[1.38] tracking-[-0.01em] text-ink lg:text-[32px] lg:leading-[1.34] xl:text-[36px] xl:leading-[1.3]">
            {copy.title}
          </h1>
          {originalTitle && <p className="mt-2.5 text-[15px] leading-relaxed text-ink-4">{originalTitle}</p>}
          {item.social_post && <PostAuthor post={item.social_post} words={words} />}

          <p className="mt-2 text-[13px] text-ink-4">
            {words.publicHere} {firstPublicAt ? <time dateTime={firstPublicAt}>{fullDateTime(firstPublicAt)}</time> : words.timeNotRecorded}
          </p>
          <Attribution value={credit} publishers={!sole} words={words} />
          {copy.summary && (
            <section className="mt-7 xl:mt-8">
              <div className="mb-2 text-[13px] font-semibold text-accent">
                {copy.excerpt ? words.sourceExcerpt : summaryOnly ? words.summary : words.aiGuide}
              </div>
              <p className="reading-serif max-w-[38em] text-[18px] leading-[1.7] text-ink xl:text-[20px] xl:leading-[1.7]">{copy.summary}</p>
            </section>
          )}

          {item.reason && !summaryOnly && (
            <section className="mt-6 border-t border-line pt-4 lg:hidden">
              <div className="mb-1 text-[13px] font-semibold text-ink-3">{words.reason}</div>
              <p className="text-[16px] leading-[1.75] text-ink-2">{item.reason}</p>
            </section>
          )}

          <GroupSources item={item} words={words} locale={locale} />

          {!bodyHtml && !bodyLoading && (
            <section className="mt-7 rounded-control bg-bg-sunk px-4 py-3 text-[14.5px] leading-relaxed text-ink-3" aria-label={words.bodyStatus}>
              <h2 className="font-semibold">
                {view.readingState === "pending"
                  ? words.bodyPendingTitle
                  : view.readingState === "restricted" || summaryOnly
                    ? words.guideOnlyTitle
                    : words.noBodyTitle}
              </h2>
              <p className="mt-1">
                {view.readingState === "pending"
                  ? words.bodyPendingText
                  : view.readingState === "restricted" || summaryOnly
                    ? words.guideOnlyText
                    : words.noBodyText}
              </p>
              <a href={item.original_url} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-accent">
                {words.openSourceOriginal}
              </a>
            </section>
          )}

          {((body && (bodyHtml || bodyLoading)) || (item.social_post && view.hasTranslation)) && (
            <section id="article-body" className="mt-9 scroll-mt-16 border-t border-line pt-4 xl:mt-10">
              <div className="mb-6 flex items-center justify-between gap-3">
                <span className="text-[13px] text-ink-4">{bodyLabel ?? words.quote}</span>
                {view.hasTranslation && (
                  <LanguageSwitch
                    label={bodyHtml || bodyLoading ? words.bodyLanguage : words.quoteLanguage}
                    active={lang}
                    options={[
                      { key: "zh", label: bodyHtml || bodyLoading ? words.chineseTranslation : words.chinese, to: to(`/items/${item.id}`) },
                      { key: "original", label: words.original, to: to(`/items/${item.id}/original`) },
                    ]}
                  />
                )}
              </div>
              {view.hasTranslation && lang === "zh" && body && !body.complete && (
                <p className="mb-5 rounded-control bg-bg-sunk px-3 py-2 text-[14px] text-ink-3">{words.incompleteTranslation}</p>
              )}
              {translationPending && (
                <p data-translation-pending="" className="mb-5 rounded-control bg-bg-sunk px-3 py-2 text-[14px] text-ink-3">
                  {words.translationPending}
                </p>
              )}
              {bodyLoading && <BodyPending state={bodyState} original={item.original_url} onRetry={retry} words={words} />}
              {bodyHtml && <ArticleBody key={`${item.id}:${item.revision}:${lang}`} html={bodyHtml} words={words} />}
              {body && bodyHtml && (
                <BodyNotice source={item.publisher.name} author={item.author} original={item.original_url} chineseOriginal={chineseOriginal} words={words} />
              )}
            </section>
          )}

          {item.social_post && <PostMedia key={`${item.id}:${item.revision}`} media={item.social_post.media} href={item.original_url} words={words} />}
          {item.social_post?.quoted && text?.quoted && <QuotedPost quoted={item.social_post.quoted} text={text.quoted} language={lang} words={words} />}

          <p id="article-source" className="mt-8 scroll-mt-16 text-[14px] text-ink-4">
            {words.sourceColon}
            <a href={item.original_url} target="_blank" rel="noopener noreferrer" className="text-ink-3 hover:text-accent">
              {item.publisher.name}
            </a>
            <span> · {hostOf(item.original_url)}</span>
          </p>

          <Attribution value={credit} full publishers={!sole} words={words} />
          <p className="mt-3 text-[13px] leading-relaxed text-ink-4">
            {words.aiNotice}
            {item.manual_revision_label ? words.aiNoticeEdited : ""}
            {words.aiNoticeEnd}
          </p>
          <RelatedCoverage item={item} words={words} locale={locale} />
          <Link to={localizedPath(feedbackPath(pathname, search), locale)} className="mt-4 inline-block text-[14px] text-accent">
            {words.reportError}
          </Link>
          {item.company_notes.length > 0 && (
            <section className="mt-7 border-t border-line pt-4" aria-label={words.companies}>
              <h2 className="text-[16px] font-semibold">{words.companies}</h2>
              <ul className="mt-3 space-y-4">
                {item.company_notes.map((company) => (
                  <li key={`${company.name_zh ?? ""}:${company.original_name}`}>
                    <h3 className="text-[15px] font-semibold">
                      {company.name_zh}
                      {company.original_name !== (company.name_zh ?? "") ? fill(words.parenthesis, { value: company.original_name }) : ""}
                    </h3>
                    {company.description && <p className="mt-1 text-[15px] leading-relaxed text-ink-3">{company.description}</p>}
                    <p className="mt-1 flex flex-wrap gap-x-3 text-[13px] text-ink-4">
                      {words.dataSource}
                      {company.sources.map((source) => (
                        <a key={source.url} href={source.url} target="_blank" rel="noopener noreferrer" className="text-accent">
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
            <section className="mt-7 border-t border-line pt-4" aria-label={words.relatedPolicies}>
              <h2 className="text-[16px] font-semibold">{words.relatedPolicies}</h2>
              <ul className="mt-3 space-y-3">
                {item.related_policies.map((policy) => (
                  <li key={policy.id}>
                    <Link to={to(`/policies/${encodeURIComponent(policy.id)}`)} className="text-[15px] text-accent">
                      {policy.title}
                    </Link>
                    {(policy.jurisdiction || policy.document_number) && (
                      <p className="mt-1 text-[13px] text-ink-4">
                        {[policy.jurisdiction && jurisdictionLabel(policy.jurisdiction, locale), policy.document_number].filter(Boolean).join(" · ")}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {item.tags.length > 0 && (
            <div className="mt-4 flex flex-wrap gap-1.5 lg:hidden">
              {item.tags.slice(0, 6).map((t) => (
                <Link key={t} to={to(`/all?tag=${encodeURIComponent(t)}`)} className="chip">
                  #{tagLabel(t, locale)}
                </Link>
              ))}
            </div>
          )}

          <StoryFollowups item={item} words={words} locale={locale} />

          {related.length > 0 && (
            <section className="mt-8">
              <h2 className="mb-2 text-[15px] font-semibold text-ink">{words.relatedStories}</h2>
              <ul className="divide-y divide-line-soft">
                {related.map((s) => (
                  <li key={s.id}>
                    <Link to={to(`/story/${s.id}`)} className="block py-2.5 text-[15px] text-ink-2 hover:text-accent">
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
        onShare={() => setSheet("actions")}
        onOutline={showOutline ? () => setSheet("outline") : undefined}
        words={words}
      />
      <Sheet
        open={sheet !== null}
        onClose={() => setSheet(null)}
        title={sheet === "outline" ? words.articleContents : sheet === "poster" ? words.shareImage : words.moreActions}
        words={words}
      >
        {sheet === "poster" ? (
          <SharePoster key={itemKey} id={item.id} title={item.title} words={words} />
        ) : sheet === "outline" ? (
          <nav aria-label={words.phoneContents}>
            <ol>
              {outlineEntries.map((entry) => (
                <li key={entry.id}>
                  <a
                    href={`#${entry.id}`}
                    aria-current={readingAnchor === entry.id ? "location" : undefined}
                    className={`flex min-h-12 items-center gap-3 rounded-control py-2 text-[16px] transition-colors hover:bg-bg-sunk ${readingAnchor === entry.id ? "bg-accent-soft text-accent" : ""} ${entry.level > 2 ? "pl-6" : "px-2"}`}
                    onClick={(event) => {
                      event.preventDefault();
                      setSheet(null);
                      requestAnimationFrame(() => goToSection(entry.id));
                    }}
                  >
                    <span className="flex-1">{entry.text}</span>
                    {readingAnchor === entry.id && <span className="text-[13px] text-accent">{words.readingHere}</span>}
                  </a>
                </li>
              ))}
            </ol>
          </nav>
        ) : (
          <div className="space-y-1">
            <button
              type="button"
              className="flex min-h-12 w-full items-center gap-3 rounded-control px-2 text-[16px] hover:bg-bg-sunk"
              onClick={() => setSheet("poster")}
            >
              <Icon name="share" size={20} />
              {words.shareImage}
            </button>
            <button
              type="button"
              className="flex min-h-12 w-full items-center gap-3 rounded-control px-2 text-[16px] hover:bg-bg-sunk"
              onClick={() => {
                setSheet(null);
                void share();
              }}
            >
              <Icon name="share" size={20} />
              {words.shareLink}
            </button>
            <button
              type="button"
              className="flex min-h-12 w-full items-center gap-3 rounded-control px-2 text-[16px] hover:bg-bg-sunk"
              onClick={async () => {
                setSheet(null);
                try {
                  await navigator.clipboard.writeText(shareUrl);
                  setToast(words.linkCopied);
                } catch {
                  setToast(words.copyFailed);
                }
              }}
            >
              <Icon name="copy" size={20} />
              {words.copyLink}
            </button>
          </div>
        )}
      </Sheet>
      {toast && (
        <div
          role="status"
          className="fixed bottom-[calc(80px+env(safe-area-inset-bottom))] left-1/2 z-50 -translate-x-1/2 rounded-full bg-ink px-4 py-2 text-[14px] text-bg shadow-[var(--shadow-pop)] lg:bottom-8"
        >
          {toast}
        </div>
      )}
    </div>
  );
}
