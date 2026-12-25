// The page footers (PG-00 §1, DEC-78, INV-46). Desktop: the lockup and the AI notice, the secondary links with the
// correction and takedown entry, the filing numbers and the copyright. Phones: the filing numbers under the page,
// except on 我的, which has a fuller footer of its own. A number not configured for the deployment is not shown.
// The desktop footer also offers the other language (TASK-0946), as the header's "更多" menu does.
import { useLocation } from "react-router";
import type { SiteFilings } from "@amp/contracts/http/public";
import { SITE } from "@amp/industry/site";
import { feedbackPath } from "../../app/lib/feedback-origin.ts";
import { basePath, localeOf, localizedPath, otherLanguagePath, type Words, wordsFor } from "../i18n/locale.ts";
import { Link } from "../parts/link.tsx";
import { hasFilings, useShellData } from "./data.ts";
import { Wordmark } from "./Wordmark.tsx";

/** ICP links to the MIIT filing query; the public-security number links to the national query page with its code. */
export function FilingLinks({ filings, words, linkClassName }: { filings: SiteFilings; words: Words; linkClassName?: string }) {
  return (
    <>
      {filings.icp && (
        <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer" className={linkClassName}>
          {filings.icp}
        </a>
      )}
      {filings.publicSecurity && (
        <a
          href={`https://beian.mps.gov.cn/#/query/webSearch?code=${filings.publicSecurity.code}`}
          target="_blank"
          rel="noopener noreferrer"
          className={linkClassName}
        >
          {filings.publicSecurity.text}
        </a>
      )}
      {filings.newsLicense && (
        <span>
          {words.license}
          {filings.newsLicense}
        </span>
      )}
    </>
  );
}

export function SiteFooter() {
  const { pathname, search } = useLocation();
  const locale = localeOf(pathname);
  const words = wordsFor(locale);
  const { filings } = useShellData();
  const link = "hover:text-ink-2";
  return (
    <footer className="mt-16 hidden border-t border-line bg-surface-2 lg:block">
      <div className="site-frame flex flex-wrap items-center gap-x-6 gap-y-3 py-6 text-[13px] text-ink-4">
        <Link to={localizedPath("/", locale)} className="shrink-0" aria-label={`${SITE.name} ${words.homeLabel}`}>
          <Wordmark size={17} />
        </Link>
        <span>{words.footerNote}</span>
        {words.contentNote && <span>{words.contentNote}</span>}
        <nav className="flex flex-wrap gap-x-4 gap-y-1" aria-label={words.footerNav}>
          <Link to={localizedPath("/about", locale)} className={link}>
            {words.about}
          </Link>
          <Link to={localizedPath("/terms", locale)} className={link}>
            {words.terms}
          </Link>
          <Link to={localizedPath("/privacy", locale)} className={link}>
            {words.privacy}
          </Link>
          <Link to={localizedPath(feedbackPath(pathname, search), locale)} className={link}>
            {words.corrections}
          </Link>
          <Link to={otherLanguagePath(pathname, search, locale)} hrefLang={words.otherLang} lang={words.otherLang} data-footer-language="" className={link}>
            {words.switchTo}
          </Link>
        </nav>
        <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1">
          <FilingLinks filings={filings} words={words} linkClassName={link} />
          <span>
            © {new Date().getFullYear()} {SITE.name}
          </span>
        </div>
      </div>
    </footer>
  );
}

export function MobileFooter() {
  const { pathname } = useLocation();
  const { filings } = useShellData();
  if (basePath(pathname).replace(/\/+$/, "") === "/more" || !hasFilings(filings)) return null;
  return (
    <footer className="mt-10 flex flex-wrap justify-center gap-x-4 gap-y-1 border-t border-line-soft pb-2 pt-4 text-center text-[12px] text-ink-4 lg:hidden">
      <FilingLinks filings={filings} words={wordsFor(localeOf(pathname))} linkClassName="hover:text-ink-3" />
    </footer>
  );
}
