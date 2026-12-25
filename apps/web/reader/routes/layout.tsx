// The frame around every page of the rewritten reader (TASK-0793): the desktop header with the sections, search,
// language and light/dark switches; on phones the top row and the tab bar; the footers with the filing numbers; and
// the content guard around the page. It counts a page view for the admin's 访问概况; its error page does not, so a
// 404 is never counted. Shell parts live in reader/shell.
import type { ReactNode } from "react";
import { createContext, isRouteErrorResponse, Outlet, type ShouldRevalidateFunction, useLocation, useMatches, useRouteError } from "react-router";
import { schemas as publicSchemas, SiteMeta } from "@amp/contracts/http/public";
import { markDegraded } from "../../shared/cache.server.ts";
import { useVisitBeacon } from "../lib/visit-beacon.ts";
import { basePath, localeOf, localizedPath, wordsFor } from "../i18n/locale.ts";
import { readSite } from "../lib/api.server.ts";
import { readOrRecall, useLastRead } from "../lib/last-read.ts";
import { LeavesFocus, usePageChange } from "../lib/way.ts";
import { Link, useLetGo } from "../parts/link.tsx";
import { ACTION } from "../parts/phone-actions.tsx";
import { FootProvider } from "../parts/toast.tsx";
import { SearchProvider } from "../search/overlay.tsx";
import { Stopped } from "../parts/retry.tsx";
import { BackToTop, ListKeys, NavigationProgress, PageName } from "../shell/Chrome.tsx";
import { ContentGuard } from "../shell/ContentGuard.tsx";
import { NO_FILINGS, type ServedVersion, type ShellData } from "../shell/data.ts";
import { MobileFooter, SiteFooter } from "../shell/Footer.tsx";
import { SiteHeader } from "../shell/Header.tsx";
import { NewsScope } from "../shell/NewsScope.tsx";
import { LanguageOffer } from "../shell/LanguageOffer.tsx";
import { OfflineNotice, unreached } from "../shell/Offline.tsx";
import { MobileTabBar, PhoneFallbackBar, SearchButton } from "../shell/Phone.tsx";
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

/** A page that is still at hand comes back at once when the reader returns to it (lib/last-read.ts). */
export const clientMiddleware: Route.ClientMiddlewareFunction[] = [({ request }, next) => readOrRecall(new URL(request.url), next, unreached)];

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
        <div className="flex min-h-dvh flex-col text-ink">
          <NavigationProgress />
          <PageName />
          <OfflineNotice />
          <a
            href="#main"
            className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[70] focus:rounded-control focus:bg-surface focus:px-3 focus:py-2"
          >
            {words.skip}
          </a>
          <SiteHeader />
          <main id="main" className="site-main min-w-0 flex-1 overflow-x-clip outline-none pb-[calc(96px+env(safe-area-inset-bottom))] lg:pb-0 lg:pt-7">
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
          <ListKeys />
        </div>
      </SearchProvider>
    </FootProvider>
  );
}

export default function Layout() {
  useVisitBeacon();
  useLastRead();
  const { pathname } = useLocation();
  const page = useMatches().at(-1)?.id;
  return (
    <Shell scope={basePath(pathname) !== "/"}>
      <LanguageOffer />
      <ContentGuard>
        <LeavesFocus page={page}>
          <Outlet />
        </LeavesFocus>
      </ContentGuard>
    </Shell>
  );
}

/** What a page shows when it could not be read or is not there: one sentence, and the way on. */
export function ErrorBoundary() {
  const error = useRouteError();
  const { pathname } = useLocation();
  const locale = localeOf(pathname);
  const words = wordsFor(locale);
  // What was taken down is not there either; trying again would not bring it back.
  const cut = unreached(error);
  const notFound = isRouteErrorResponse(error) && (error.status === 404 || error.status === 410);
  const [title, body] = notFound
    ? [words.notFound, words.notFoundBody]
    : cut
      ? [words.unreached, words.unreachedBody]
      : [words.unavailable, words.unavailableBody];
  const quiet = `${ACTION} bg-surface text-ink shadow-[var(--shadow-card)]`;
  return (
    <Shell>
      <Stopped title={title} text={body} retry={notFound ? null : cut ? "here" : "afresh"}>
        {notFound && (
          <>
            <SearchButton locale={locale} words={words} className={`${ACTION} bg-accent text-accent-contrast`}>
              {words.searchHint}
            </SearchButton>
            <Link to={localizedPath("/all", locale)} className={quiet}>
              {words.browseAll}
            </Link>
          </>
        )}
        <Link reloadDocument to={localizedPath("/", locale)} className={quiet}>
          {words.home}
        </Link>
      </Stopped>
    </Shell>
  );
}
