import { ArticleBody } from "../features/item/ArticleBody";
import { localeOf, useLocale, useTr, useDateFormat, useLocalize, useTagLabel } from "../i18n";
import { PostAuthor, PostMedia, QuotedPost } from "../features/item/OriginalPost";
import { SharePoster } from "../features/item/SharePoster";
import { Sheet } from "../components/ui/Sheet";
import { ReaderToolbar } from "../features/item/ReaderTools";
import { useCurrentSection } from "../lib/motion";
import { markRead } from "../lib/local-state";
import { ReadingFaceToggle } from "../components/ui/ReadingFace";
import { SITE } from "@amp/industry/site";
import { useEffect, useRef, useState } from "react";
import { useLoaderData, useLocation } from "react-router";
import { Link, useNavigate } from "../i18n/navigation";
import type { Route } from "./+types/item";
import { XPostDetailFields, ReportGroupDetailFields } from "@amp/contracts/http/public";
import type { ReportGroupedSiteItemDetail as SiteItemDetail } from "@amp/contracts/site";
import { apiGet, loadOr404, readerPageHeaders } from "../lib/api.server";
import { breadcrumbLd, pageMeta, siteUrl, titled } from "../lib/seo";
import { fullDateTime, newsSourceDate } from "../lib/format";
import { SelectedBadge } from "../components/ui/Badge.tsx";
import { ScoreLabel } from "../components/ui/Score.tsx";
import { PillTabs } from "../components/ui/Tabs";
import { ArticleLayout, RailSection } from "../components/ui/Page";
import { Menu, MenuItem } from "../components/ui/Menu.tsx";
import { StarButton, Attribution, soleCredit } from "../features/feed/parts";
import { GroupSources } from "../features/feed/ReadingGroup";
import { RelatedCoverage } from "../features/item/RelatedCoverage";
import { feedbackPath } from "../lib/feedback-origin";
import { StoryFollowups } from "../features/item/StoryFollowups";
import { IconArrowLeft, IconCopy, IconExternal, IconMenu, IconShare } from "../components/icons";
import { ThemeToggle } from "../components/shell/ThemeSwitch";
import { useDeferredBody, withoutBody, type BodyState } from "../features/item/deferred-body";
import { translationSeen, useTranslationArrival } from "../features/item/on-demand-translation";

export async function loader({ params, request }: Route.LoaderArgs) {
  const item = await loadOr404(
    async () => {
      const value = await apiGet<SiteItemDetail>(`/api/site/items/${encodeURIComponent(params.id)}?readingGroups=reports-v1`, { signal: request.signal });
      XPostDetailFields.parse(value.x === undefined ? {} : { x: value.x });
      const item = { ...value, ...ReportGroupDetailFields.parse(value.reportGroup === undefined ? {} : { reportGroup: value.reportGroup }) };
      return withoutBody(item, `/api/site/items/${encodeURIComponent(params.id)}?readingGroups=reports-v1`);
    },
    { signal: request.signal },
  );
  return { item };
}

/**
 * The title and summary in the page's language: on the English interface the item's English copy when it has one
 * (TASK-0595, Owner 2026-11-08), otherwise its Chinese copy as before.
 */
function readerCopy(item: Pick<SiteItemDetail, "title" | "summary" | "english">, english: boolean) {
  const copy = english ? (item.english ?? null) : null;
  return { title: copy?.title ?? item.title, summary: copy?.summary ?? item.summary };
}

export function meta({ loaderData, location }: Route.MetaArgs) {
  if (!loaderData) return [{ title: titled("内容不存在") }, { name: "robots", content: "noindex" }];
  const { item } = loaderData;
  const copy = readerCopy(item, localeOf(location.pathname) === "en");
  return pageMeta({
    title: copy.title,
    description: copy.summary ?? undefined,
    path: `/items/${item.id}`,
    image: `/og/items/${item.id}.png`,
    type: "article",
    noindex: !item.indexable,
    jsonLd: breadcrumbLd([
      { name: SITE.name, path: "/" },
      { name: item.selected ? "精选" : "全部动态", path: item.selected ? "/" : "/all" },
      { name: copy.title, path: `/items/${item.id}` },
    ]),
  });
}

/** The HTML may be shared briefly (TASK-0672); its data is read fresh. */
export function headers() {
  return readerPageHeaders();
}

/** A 2px accent line across the top that follows long bodies. */
function ReadingProgress() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame = 0;
      const max = document.documentElement.scrollHeight - window.innerHeight;
      if (ref.current) ref.current.style.transform = `scaleX(${max > 0 ? Math.min(1, Math.max(0, window.scrollY / max)) : 0})`;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
    };
  }, []);
  return (
    <div
      ref={ref}
      aria-hidden="true"
      className="fixed inset-x-0 top-0 z-50 h-[2px] origin-left scale-x-0 bg-accent transition-transform duration-150 ease-out"
    />
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

/**
 * Under every body on our own page: whose text it is, where the original is, and how to read the AI translation
 * (Owner 2026-11-07, DEC-78补充·新闻原文全文与中文译文, TASK-0569).
 */
function BodyNotice({ item, chineseOriginal }: { item: Pick<SiteItemDetail, "source" | "author" | "links">; chineseOriginal: boolean }) {
  const tr = useTr();
  return (
    <aside
      data-body-notice
      aria-label={tr("版权与翻译说明")}
      className="mt-8 rounded-control border border-line px-4 py-3 text-[13.5px] leading-relaxed text-ink-3"
    >
      <p className="break-words">
        {tr("来源：")}
        <span className="text-ink-2">{item.source.name}</span>
        {item.author ? (
          <>
            {" · "}
            {tr("作者：")}
            <span className="text-ink-2">{item.author}</span>
          </>
        ) : null}
        {" · "}
        <a href={item.links.original} target="_blank" rel="noopener noreferrer" className="text-accent">
          {tr("查看原文")}
        </a>
      </p>
      <p className="mt-1">{chineseOriginal ? tr("版权归原作者或来源所有。") : tr("中文为 AI 翻译，仅供参考，以原文为准；版权归原作者或来源所有。")}</p>
    </aside>
  );
}

/**
 * Where the full text appears once the browser has read it (TASK-0673): the server-rendered page has only this, so
 * search engines index our title and 导读 but not the reprinted text. Without scripts the reader is told how to read it.
 */
function BodyPending({ state, original, onRetry }: { state: BodyState; original: string; onRetry: () => void }) {
  const tr = useTr();
  // The loading line is the browser's own: the server HTML (and a reader without scripts) gets the noscript line only.
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  return (
    <div data-body-pending={state} className="rounded-control bg-bg-sunk px-4 py-3 text-[14.5px] leading-relaxed text-ink-3">
      <noscript>
        <p>
          {tr("全文需在浏览器中打开本页查看。")}{" "}
          <a href={original} target="_blank" rel="noopener noreferrer" className="text-accent">
            {tr("打开来源原文")}
          </a>
        </p>
      </noscript>
      {state === "failed" ? (
        <p role="status">
          {tr("正文暂时没有加载出来。")}{" "}
          <button type="button" onClick={onRetry} className="text-accent">
            {tr("重试")}
          </button>
          {" · "}
          <a href={original} target="_blank" rel="noopener noreferrer" className="text-accent">
            {tr("打开来源原文")}
          </a>
        </p>
      ) : (
        mounted && (
          <p data-body-loading aria-live="polite">
            {tr("正文加载中…")}
          </p>
        )
      )}
    </div>
  );
}

async function shareOrCopy(item: Pick<SiteItemDetail, "id" | "title">, path: string): Promise<"shared" | "copied" | null> {
  const url = `${siteUrl()}${path}`;
  try {
    if (navigator.share && matchMedia("(pointer: coarse)").matches) {
      await navigator.share({ title: item.title, url });
      return "shared";
    }
    await navigator.clipboard.writeText(`${item.title}\n${url}`);
    return "copied";
  } catch {
    return null;
  }
}

export default function ItemPage() {
  const df = useDateFormat();
  const tr = useTr();
  const { item: page } = useLoaderData<typeof loader>();
  const { item, state: bodyState, retry: retryBody } = useDeferredBody(page);
  const bodyLoading = bodyState !== "ready";
  useEffect(() => {
    markRead(item.id);
  }, [item.id]);
  const currentLocation = useLocation();
  const navigate = useNavigate();
  const tagLabel = useTagLabel();
  // The article's address in this page's language: what is shared from the English interface opens in English.
  const itemPath = useLocalize()(`/items/${item.id}`);
  const copy = readerCopy(item, useLocale() === "en");
  const hasTranslation = item.hasTranslation || !!item.x?.quoted?.translation?.trim();
  const lang = item.bodyLanguage;
  const [toast, setToast] = useState<string | null>(null);
  const itemKey = `${item.id}:${item.revision}`;
  const [sheetState, setSheetState] = useState<{ key: string; view: "outline" | "actions" | "poster" } | null>(null);
  const sheet = sheetState?.key === itemKey ? sheetState.view : null;
  const setSheet = (view: "outline" | "actions" | "poster" | null) => setSheetState(view ? { key: itemKey, view } : null);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 1600);
    return () => clearTimeout(t);
  }, [toast]);
  const share = async () => {
    const r = await shareOrCopy(item, itemPath);
    if (r === "copied") setToast(tr("链接已复制"));
  };

  const bodyHtml = lang === "zh" ? (item.body?.zh ?? item.body?.original) : (item.body?.original ?? item.body?.zh);
  // A foreign article whose Chinese translation is still being made opens on its original text (TASK-0569).
  const hasOriginal = !!item.body?.original || !!item.deferredBody?.original;
  const translationPending = item.readingState === "pending" && lang === "original" && hasOriginal && item.body?.zhKind !== "original";
  // Opening the page asks for the translation; it replaces the original once it is made, and a partial translation
  // the complete one (TASK-0768).
  const partialTranslation = lang === "zh" && item.body?.zhKind === "translation" && item.body.complete === false;
  useTranslationArrival(
    item.deferredBody?.path ?? null,
    translationPending || partialTranslation,
    translationSeen(item.readingState ?? "", item.body?.complete),
  );
  const chineseOriginal = item.body?.zhKind === "original";
  const bodyLabel = !item.body
    ? null
    : lang === "zh" && item.body.zhKind === "translation"
      ? tr("正文 · AI 翻译")
      : lang === "original" || chineseOriginal
        ? tr("正文 · 原文")
        : tr("正文");
  // The source's own date. Finding the page is not a publication date (收录时间 stays labeled as such).
  const sourceDate = newsSourceDate(item.sourceTime, item.publishedAt);
  const publishedIso = sourceDate && !sourceDate.dateOnly ? sourceDate.dateTime : null;
  const dateOnly = sourceDate?.dateOnly ?? false;
  const publishedAttr = sourceDate?.dateTime ?? null;
  const summaryOnly = item.readingMode === "summary-only";
  const showOutline = item.outline.length >= 3;
  const [readingAnchor, goToSection] = useCurrentSection(
    item.outline.map((entry) => entry.id),
    showOutline && !!bodyHtml,
    itemKey,
  );
  const originalLabel = tr("打开原文");

  const related = item.relatedStories.filter((s) => s.publicId !== item.story?.publicId);

  const back = () => {
    if (window.history.state?.idx > 0) navigate(-1);
    else navigate(item.selected ? "/" : "/all");
  };
  const backButton = (
    <button
      type="button"
      onClick={back}
      className="-ml-1.5 inline-flex h-8 items-center gap-1.5 rounded-full px-1.5 text-[15px] text-ink-2 transition-colors hover:text-ink lg:text-[14px] lg:text-ink-3"
    >
      <IconArrowLeft size={16} /> {tr("返回")}
    </button>
  );
  const moreMenu = (
    <Menu label={tr("分享")} trigger={<IconShare size={16} />}>
      {(close) => (
        <>
          <MenuItem
            icon={<IconShare size={15} />}
            onSelect={() => {
              close();
              void share();
            }}
          >
            {tr("分享链接")}
          </MenuItem>
          <MenuItem
            icon={<IconShare size={15} />}
            onSelect={() => {
              close();
              setSheet("poster");
            }}
          >
            {tr("分享图片")}
          </MenuItem>
          <MenuItem
            icon={<IconCopy size={15} />}
            onSelect={async () => {
              close();
              try {
                await navigator.clipboard.writeText(`${siteUrl()}${itemPath}`);
                setToast(tr("链接已复制"));
              } catch {
                // clipboard unavailable
              }
            }}
          >
            {tr("复制链接")}
          </MenuItem>
        </>
      )}
    </Menu>
  );
  // Desktop actions head the right rail, one row as tall as 返回 at the head of the left one.
  const actions = (
    <div className="flex items-center gap-1">
      <a
        href={item.links.original}
        target="_blank"
        rel="noopener noreferrer"
        className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-full border border-line-strong bg-surface px-3.5 text-[13.5px] font-medium text-ink-2 transition-colors hover:border-ink-4 hover:text-ink"
      >
        {originalLabel} <IconExternal size={13} />
      </a>
      <StarButton item={item} size={32} />
      {bodyHtml && <ReadingFaceToggle />}
      {moreMenu}
    </div>
  );
  const verdict = (item.selected || item.score !== null) && (
    <div className="flex items-center gap-2">
      {item.selected && <SelectedBadge />}
      <ScoreLabel score={item.score} />
    </div>
  );

  // Rails: the piece's facts on the left (wide screens), the editor's notes on the right, the outline
  // under the facts (or under the notes when only the right rail shows).
  const facts = (
    <RailSection title={tr("来源")}>
      {/* The wide-screen rail is where ≥2xl readers find the source: its name opens the original, as in the top line. */}
      {soleCredit(item) ? (
        <a
          href={soleCredit(item)!.url}
          target="_blank"
          rel="noopener noreferrer"
          className="block text-[15px] font-semibold leading-snug text-ink hover:text-accent hover:underline"
        >
          {item.source.name}
        </a>
      ) : (
        <div className="text-[15px] font-semibold leading-snug text-ink">{item.source.name}</div>
      )}
      <div className="mt-1 text-[13.5px] leading-relaxed text-ink-3">{item.author ?? hostOf(item.links.original)}</div>
      <div className="mt-3 text-[13px] text-ink-4">
        {sourceDate?.label ?? tr("发布时间")}
        {sourceDate && !sourceDate.dateOnly ? tr(" · 北京时间") : ""}
      </div>
      {sourceDate && publishedAttr ? (
        <>
          <time dateTime={publishedAttr} className="mono mt-0.5 block text-[13.5px] text-ink-2">
            {sourceDate.text}
          </time>
          {!dateOnly && publishedIso && (
            <div className="mt-0.5 text-[13px] text-ink-4" suppressHydrationWarning>
              {Date.parse(publishedIso) <= Date.now() ? df.relativeTime(publishedIso) : tr("原文标注")}
            </div>
          )}
        </>
      ) : (
        <>
          <div className="mt-0.5 text-[13.5px] text-ink-2">{tr("尚未确认")}</div>
          <div className="mt-3 text-[13px] text-ink-4">{tr("收录时间")}</div>
          <time dateTime={item.discoveredAt} className="mono mt-0.5 block text-[13.5px] text-ink-2">
            {fullDateTime(item.discoveredAt)}
          </time>
        </>
      )}
    </RailSection>
  );
  const outline = showOutline && (
    <RailSection title={tr("本文目录")}>
      <nav aria-label={tr("本文目录")}>
        <ol className="-ml-px space-y-0.5 border-l border-line">
          {item.outline.map((o) => (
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
        <RailSection title={tr("推荐理由")}>
          {verdict && <div className="mb-3">{verdict}</div>}
          <p className="text-[14.5px] leading-[1.8] text-ink-2">{item.reason}</p>
        </RailSection>
      ) : (
        verdict && <RailSection title={tr("AI 评分")}>{verdict}</RailSection>
      )}
      {item.tags.length > 0 && (
        <RailSection title={tr("标签")}>
          <div className="flex flex-wrap gap-1.5">
            {item.tags.slice(0, 8).map((t) => (
              <Link key={t} to={`/all?tag=${encodeURIComponent(t)}`} className="chip">
                #{tagLabel(t)}
              </Link>
            ))}
          </div>
        </RailSection>
      )}
    </>
  );

  return (
    <div className="mx-auto max-w-[var(--page-max-reading)] pb-8">
      {item.body && <ReadingProgress />}

      <div data-phone-bar="" className="sticky top-0 z-30 -mx-4 flex h-12 items-center gap-1.5 border-b border-line-soft bg-bg/95 px-4 backdrop-blur lg:hidden">
        {backButton}
        <span className="flex-1" />
        <ThemeToggle compact />
        <button
          type="button"
          aria-label={tr("更多操作")}
          onClick={() => setSheet("actions")}
          className="grid size-10 place-items-center rounded-full text-ink-3"
        >
          <IconMenu size={20} />
        </button>
      </div>

      {/* The text on the page in one column; back and the facts in the left rail, actions and notes in the right. */}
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
          {item.manualRevisionLabel && <p className="mb-3 text-[13px] text-ink-3">{item.manualRevisionLabel}</p>}
          <div className="mb-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[14px] text-ink-3 2xl:hidden">
            {soleCredit(item) ? (
              <a href={soleCredit(item)!.url} target="_blank" rel="noopener noreferrer" className="font-semibold text-ink-2 hover:text-accent hover:underline">
                {item.source.name}
              </a>
            ) : (
              <span className="font-semibold text-ink-2">{item.source.name}</span>
            )}
            {item.author && <span>· {item.author}</span>}
            <span>·</span>
            {sourceDate && publishedAttr ? (
              <>
                <time dateTime={publishedAttr} className="mono">
                  {sourceDate.text}
                </time>
                {!dateOnly && publishedIso && (
                  <span suppressHydrationWarning>· {Date.parse(publishedIso) <= Date.now() ? df.relativeTime(publishedIso) : tr("原文标注")}</span>
                )}
              </>
            ) : (
              <>
                <span>{tr("尚未确认")}</span>
                <span>{tr("· 收录时间")}</span>
                <time dateTime={item.discoveredAt} className="mono">
                  {fullDateTime(item.discoveredAt)}
                </time>
              </>
            )}
            {item.selected && (
              <span className="ml-1 lg:hidden">
                <SelectedBadge />
              </span>
            )}
            {item.score !== null && (
              <span className="ml-1 lg:hidden">
                <ScoreLabel score={item.score} />
              </span>
            )}
          </div>
          <h1 className="text-[26px] font-bold leading-[1.38] tracking-[-0.01em] text-ink lg:text-[32px] lg:leading-[1.34] xl:text-[36px] xl:leading-[1.3]">
            {copy.title}
          </h1>
          {/* An English original's own title is the English title: not repeated under it. */}
          {item.originalTitle && item.originalTitle !== copy.title && <p className="mt-2.5 text-[15px] leading-relaxed text-ink-4">{item.originalTitle}</p>}
          {item.x && <PostAuthor post={item.x} />}

          <p className="mt-2 text-[13px] text-ink-4">
            {tr("本站公开")} {item.firstPublicAt ? <time dateTime={item.firstPublicAt}>{fullDateTime(item.firstPublicAt)}</time> : tr("时间未记录")}
          </p>
          <Attribution value={item.attribution} publishers={!soleCredit(item)} />
          {copy.summary && (
            <section className="mt-7 xl:mt-8">
              <div className="mb-2 text-[13px] font-semibold text-accent">{summaryOnly ? tr("摘要") : tr("AI 导读")}</div>
              <p className="reading-serif max-w-[38em] text-[18px] leading-[1.7] text-ink xl:text-[20px] xl:leading-[1.7]">{copy.summary}</p>
            </section>
          )}

          {item.reason && !summaryOnly && (
            <section className="mt-6 border-t border-line pt-4 lg:hidden">
              <div className="mb-1 text-[13px] font-semibold text-ink-3">{tr("推荐理由")}</div>
              <p className="text-[16px] leading-[1.75] text-ink-2">{item.reason}</p>
            </section>
          )}

          {(item.reportGroup ?? item.group) && (item.reportGroup ?? item.group)!.reportCount > 1 && (
            <div className="mt-5">
              <GroupSources
                group={(item.reportGroup ?? item.group)!}
                parentId={item.id}
                filters={{ channel: "all", category: null, tag: null, scope: "all" }}
              />
            </div>
          )}

          {!bodyHtml && !bodyLoading && (
            <section className="mt-7 rounded-control bg-bg-sunk px-4 py-3 text-[14.5px] leading-relaxed text-ink-3" aria-label={tr("正文状态")}>
              <h2 className="font-semibold">
                {item.readingState === "pending"
                  ? tr("正文正在补齐")
                  : item.readingState === "restricted" || summaryOnly
                    ? tr("本站仅提供中文导读")
                    : tr("本站暂无正文")}
              </h2>
              <p className="mt-1">
                {item.readingState === "pending"
                  ? tr("中文正文正在整理，完成后会显示在这里。你也可以先查看来源原文。")
                  : item.readingState === "restricted" || summaryOnly
                    ? tr("按来源许可，本站提供中文导读和原文链接。")
                    : tr("本站暂时没有可展示的完整正文。可以阅读导读，或打开来源网站继续阅读。")}
              </p>
              <a href={item.links.original} target="_blank" rel="noopener noreferrer" className="mt-2 inline-block text-accent">
                {tr("打开来源原文")}
              </a>
            </section>
          )}

          {((item.body && (bodyHtml || bodyLoading)) || (item.x && hasTranslation)) && (
            <section id="article-body" className="mt-9 scroll-mt-16 border-t border-line pt-4 xl:mt-10">
              <div className="mb-6 flex items-center justify-between gap-3">
                <span className="text-[13px] text-ink-4">{bodyLabel ?? tr("引用")}</span>
                {hasTranslation && (
                  <PillTabs
                    size="xs"
                    layoutId="item-body-lang"
                    label={bodyHtml || bodyLoading ? tr("正文语言") : tr("引用语言")}
                    active={lang}
                    items={[
                      { key: "zh", label: bodyHtml || bodyLoading ? tr("中文译文") : tr("中文"), prefetch: "intent", replace: true, to: `/items/${item.id}` },
                      { key: "original", label: tr("原文"), prefetch: "intent", replace: true, to: `/items/${item.id}/original` },
                    ]}
                  />
                )}
              </div>
              {hasTranslation && lang === "zh" && item.body && !item.body.complete && (
                <p className="mb-5 rounded-control bg-bg-sunk px-3 py-2 text-[14px] text-ink-3">{tr("译文尚不完整，完整内容请切换到原文。")}</p>
              )}
              {translationPending && (
                <p data-translation-pending className="mb-5 rounded-control bg-bg-sunk px-3 py-2 text-[14px] text-ink-3">
                  {tr("中文译文生成中，先为你显示原文。")}
                </p>
              )}
              {bodyLoading && <BodyPending state={bodyState} original={item.links.original} onRetry={retryBody} />}
              {bodyHtml && <ArticleBody key={`${itemKey}:${lang}`} html={bodyHtml} />}
              {item.body && bodyHtml && <BodyNotice item={item} chineseOriginal={chineseOriginal} />}
            </section>
          )}
          {item.x && <PostMedia key={itemKey} media={item.x.media} href={item.links.original} />}
          {item.x?.quoted && <QuotedPost quoted={item.x.quoted} language={lang} />}

          <p id="article-source" className="mt-8 scroll-mt-16 text-[14px] text-ink-4">
            {tr("来源：")}
            <a href={item.links.original} target="_blank" rel="noopener noreferrer" className="text-ink-3 hover:text-accent">
              {item.source.name}
            </a>
            <span> · {hostOf(item.links.original)}</span>
          </p>

          <Attribution value={item.attribution} full publishers={!soleCredit(item)} />
          <p className="mt-3 text-[13px] leading-relaxed text-ink-4">
            {tr("原始来源可追溯；中文内容由 AI 辅助生成或翻译")}
            {item.manualRevisionLabel ? tr("，并经人工修订") : ""}
            {tr("，核对细节请看原文。")}
          </p>
          <RelatedCoverage value={item.eventCoverage} currentId={item.id} />
          <Link to={feedbackPath(currentLocation.pathname, currentLocation.search)} className="mt-4 inline-block text-[14px] text-accent">
            {tr("内容有误？告诉我们")}
          </Link>
          {!!item.companyContext?.length && (
            <section className="mt-7 border-t border-line pt-4" aria-label={tr("文中公司资料")}>
              <h2 className="text-[16px] font-semibold">{tr("文中公司资料")}</h2>
              <ul className="mt-3 space-y-4">
                {item.companyContext.map((company) => (
                  <li key={`${company.name}:${company.originalName}`}>
                    <h3 className="text-[15px] font-semibold">
                      {company.name}
                      {company.originalName && company.originalName !== company.name ? tr("（{value}）", { value: company.originalName }) : ""}
                    </h3>
                    {company.description && <p className="mt-1 text-[15px] leading-relaxed text-ink-3">{company.description}</p>}
                    <p className="mt-1 flex flex-wrap gap-x-3 text-[13px] text-ink-4">
                      {tr("资料出处：")}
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
          {!!item.relatedPolicies?.length && (
            <section className="mt-7 border-t border-line pt-4" aria-label={tr("相关法规文书")}>
              <h2 className="text-[16px] font-semibold">{tr("相关法规文书")}</h2>
              <ul className="mt-3 space-y-3">
                {item.relatedPolicies.map((policy) => (
                  <li key={policy.id}>
                    <Link to={`/policies/${encodeURIComponent(policy.id)}`} className="text-[15px] text-accent">
                      {policy.title}
                    </Link>
                    {(policy.jurisdiction || policy.documentNumber) && (
                      <p className="mt-1 text-[13px] text-ink-4">
                        {[policy.jurisdiction && tr.maybe(policy.jurisdiction), policy.documentNumber].filter(Boolean).join(" · ")}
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
                <Link key={t} to={`/all?tag=${encodeURIComponent(t)}`} className="chip">
                  #{tagLabel(t)}
                </Link>
              ))}
            </div>
          )}

          {item.story && (
            <section id="article-developments" className="scroll-mt-16">
              <StoryFollowups story={item.story} currentId={item.id} currentFactId={item.group?.factId} />
            </section>
          )}

          {related.length > 0 && (
            <section className="mt-8">
              <h2 className="mb-2 text-[15px] font-semibold text-ink">{tr("相关事件")}</h2>
              <ul className="divide-y divide-line-soft">
                {related.map((s) => (
                  <li key={s.publicId}>
                    <Link to={`/story/${s.publicId}`} className="block py-2.5 text-[15px] text-ink-2 hover:text-accent">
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
        originalUrl={item.links.original}
        onShare={() => setSheet("actions")}
        onOutline={showOutline ? () => setSheet("outline") : undefined}
      />
      <Sheet
        open={sheet !== null}
        onClose={() => setSheet(null)}
        title={sheet === "outline" ? tr("文章目录") : sheet === "poster" ? tr("分享图片") : tr("更多操作")}
      >
        {sheet === "poster" ? (
          <SharePoster key={itemKey} id={item.id} title={item.title} />
        ) : sheet === "outline" ? (
          <nav aria-label={tr("手机文章目录")}>
            <ol>
              {item.outline.map((entry) => (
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
                    {readingAnchor === entry.id && <span className="text-[13px] text-accent">{tr("正在读")}</span>}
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
              <IconShare size={20} />
              {tr("分享图片")}
            </button>
            <button
              type="button"
              className="flex min-h-12 w-full items-center gap-3 rounded-control px-2 text-[16px] hover:bg-bg-sunk"
              onClick={() => {
                setSheet(null);
                void share();
              }}
            >
              <IconShare size={20} />
              {tr("分享链接")}
            </button>
            <button
              type="button"
              className="flex min-h-12 w-full items-center gap-3 rounded-control px-2 text-[16px] hover:bg-bg-sunk"
              onClick={async () => {
                setSheet(null);
                try {
                  await navigator.clipboard.writeText(`${siteUrl()}${itemPath}`);
                  setToast(tr("链接已复制"));
                } catch {
                  setToast(tr("暂时无法复制，请使用浏览器分享。"));
                }
              }}
            >
              <IconCopy size={20} />
              {tr("复制链接")}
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
