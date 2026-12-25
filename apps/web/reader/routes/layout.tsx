// The frame around every page of the rewritten reader (TASK-0793): the desktop header with the sections, search,
// language and light/dark switches; on phones the top row and the tab bar; the footers with the filing numbers; and
// the content guard around the page. It counts a page view for the admin's 访问概况; its error page does not, so a
// 404 is never counted. Shell parts live in reader/shell and use nothing of the old reader (legacy-zones.json).
import type { ReactNode } from "react";
import { createContext, isRouteErrorResponse, Outlet, redirectDocument, type ShouldRevalidateFunction, useLocation, useRouteError } from "react-router";
import { SITE } from "@amp/industry/site";
import { schemas as publicSchemas, SiteMeta } from "@amp/contracts/http/public";
import { markDegraded } from "../../app/lib/cache.server.ts";
import { useVisitBeacon } from "../../app/lib/visit-beacon.ts";
import { leavesBuild, pagesServed } from "../../reader-impl.ts";
import { basePath, localeOf, localizedPath, wordsFor } from "../i18n/locale.ts";
import { readSite } from "../lib/api.server.ts";
import { readOrRecall, useLastRead } from "../lib/last-read.ts";
import { usePageChange } from "../lib/way.ts";
import { Link, useLetGo } from "../parts/link.tsx";
import { FootProvider } from "../parts/toast.tsx";
import { SearchProvider } from "../search/overlay.tsx";
import { BackToTop, NavigationProgress } from "../shell/Chrome.tsx";
import { ContentGuard } from "../shell/ContentGuard.tsx";
import { NO_FILINGS, type ServedVersion, type ShellData } from "../shell/data.ts";
import { MobileFooter, SiteFooter } from "../shell/Footer.tsx";
import { SiteHeader } from "../shell/Header.tsx";
import { NewsScope } from "../shell/NewsScope.tsx";
import { LanguageOffer } from "../shell/LanguageOffer.tsx";
import { OfflineNotice, unreached, useMending } from "../shell/Offline.tsx";
import { MobileTabBar, PhoneFallbackBar } from "../shell/Phone.tsx";
import type { Route } from "./+types/layout";

const servedVersion = createContext<ServedVersion>(null);

/**
 * A page document reads the content and withdrawal versions before any of its data and carries them, so the browser
 * re-reads the page only when they have moved since (TASK-0679 R1). Read first, a race can only leave them older than
 * the data: one extra read, never a missed withdrawal. Data requests (in-site navigation) do not need them.
 */
export const middleware: Route.MiddlewareFunction[] = [
  async ({ request, context }, next) => {
    if (new URL(request.url).pathname.endsWith(".data")) return next();
    try {
      context.set(servedVersion, (await readSite(request, "/api/site/content-version", publicSchemas.ContentVersion)).body);
    } catch {
      // The browser then re-reads once; the page itself stays out of every cache.
      markDegraded();
    }
    return next();
  },
];

/** Filing numbers and the update version that could not be read are left out, never invented, and the page is then kept out of every cache. */
export async function loader({ request, context }: Route.LoaderArgs): Promise<ShellData> {
  const contentVersion = context.get(servedVersion);
  try {
    const meta = (await readSite(request, "/api/site/meta", SiteMeta)).body;
    return { filings: meta.filings, changelogVersion: meta.changelogVersion, contentVersion };
  } catch {
    markDegraded();
    return { filings: NO_FILINGS, changelogVersion: null, contentVersion };
  }
}

export const shouldRevalidate: ShouldRevalidateFunction = () => false;

/** The pages this server sends back to the old reader one by one (reader/root.tsx names them in the document). */
const sentBack = () => document.querySelector('meta[name="amp-reader-sent-back"]')?.getAttribute("content")?.split(" ") ?? [];

/**
 * Pages served page by page (apps/web/reader-impl.ts, TASK-0791): an address the old reader answers is loaded as a
 * whole document, so this build never reads the old reader's data or shows its own unfinished page in its place.
 */
export const clientMiddleware: Route.ClientMiddlewareFunction[] = [
  ({ request }, next) => {
    const to = new URL(request.url);
    if (leavesBuild("new", window.location.pathname, to.pathname, pagesServed(sentBack()))) throw redirectDocument(to.pathname + to.search);
    return readOrRecall(to, next, unreached);
  },
];

/**
 * Phones (≤ 960px): one centred column, the tab bar below. Desktop: the page fills the frame under the header.
 * `scope`: whether the switch inside 资讯 stands above the page; the home page has it in its own row.
 */
function Shell({ scope = true, children }: { scope?: boolean; children: ReactNode }) {
  const words = wordsFor(localeOf(useLocation().pathname));
  const page = usePageChange<HTMLDivElement>();
  useLetGo();
  return (
    <FootProvider>
      <SearchProvider>
        <div className="flex min-h-dvh flex-col bg-bg text-ink">
          <NavigationProgress />
          <OfflineNotice />
          <a
            href="#main"
            className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-control focus:bg-surface focus:px-3 focus:py-2"
          >
            {words.skip}
          </a>
          <SiteHeader />
          <main id="main" className="site-main min-w-0 flex-1 overflow-x-clip pb-[calc(96px+env(safe-area-inset-bottom))] lg:pb-0 lg:pt-7">
            <div className="site-frame">
              <PhoneFallbackBar />
              {scope && <NewsScope className="mb-5 hidden lg:block" />}
              <div ref={page}>{children}</div>
              <MobileFooter />
            </div>
          </main>
          <SiteFooter />
          <MobileTabBar />
          <BackToTop />
        </div>
      </SearchProvider>
    </FootProvider>
  );
}

export default function Layout() {
  useVisitBeacon();
  useLastRead();
  const { pathname } = useLocation();
  return (
    <Shell scope={basePath(pathname) !== "/"}>
      <LanguageOffer />
      <ContentGuard>
        <Outlet />
      </ContentGuard>
    </Shell>
  );
}

const ERROR_ACTION = "press inline-flex min-h-12 items-center justify-center rounded-full px-6 text-[17px] font-semibold";

/** What a page shows when it could not be read or is not there: one sentence, and the way on. */
export function ErrorBoundary() {
  const error = useRouteError();
  const { pathname, search } = useLocation();
  const locale = localeOf(pathname);
  const words = wordsFor(locale);
  // What was taken down is not there either; trying again would not bring it back.
  const cut = unreached(error);
  const { busy, again } = useMending(cut);
  const notFound = isRouteErrorResponse(error) && (error.status === 404 || error.status === 410);
  const [title, body] = notFound
    ? [words.notFound, words.notFoundBody]
    : cut
      ? [words.unreached, words.unreachedBody]
      : [words.unavailable, words.unavailableBody];
  return (
    <Shell>
      <title>{`${title} · ${SITE.webName}`}</title>
      <meta name="robots" content="noindex" />
      <div className="mx-auto max-w-[520px] px-2 py-14 text-center lg:py-24">
        <h1 className="text-[22px] font-bold leading-[30px]">{title}</h1>
        <p className="mt-2 text-[15px] leading-6 text-ink-3">{body}</p>
        <div className="mt-7 flex flex-wrap justify-center gap-3">
          {!notFound && (
            // The same address read afresh: it works before the page's scripts do, and whatever they were holding is dropped.
            <a
              href={pathname + search}
              onClick={(event) => {
                if (!cut) return;
                event.preventDefault();
                again();
              }}
              data-waiting={busy}
              className={`${ERROR_ACTION} waiting bg-accent text-accent-contrast`}
            >
              {words.retry}
            </a>
          )}
          <Link reloadDocument to={localizedPath("/", locale)} className={`${ERROR_ACTION} bg-surface text-ink shadow-[var(--shadow-card)]`}>
            {words.home}
          </Link>
        </div>
      </div>
    </Shell>
  );
}
