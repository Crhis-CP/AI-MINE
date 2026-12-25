// What the laws' reports, a document's copies and a chain of documents share: the page's language, a document's name,
// and what stands in the place of a page or of a part that could not be read.
import { isRouteErrorResponse, useLocation, useRouteError } from "react-router";
import { useNotAPageView } from "../lib/visit-beacon.ts";
import { localeOf, localizedPath, wordsFor } from "../i18n/locale.ts";
import { BackButton } from "../parts/back.tsx";
import { ACTION } from "../parts/phone-actions.tsx";
import { Link } from "../parts/link.tsx";
import { Stopped } from "../parts/retry.tsx";
import { unreached } from "../shell/Offline.tsx";
import { ListBar, SearchButton } from "../shell/Phone.tsx";
import { lawReportWords } from "./words.ts";

export function useLawReports() {
  const locale = localeOf(useLocation().pathname);
  /** What laws say is told in Chinese on both interfaces, except where only an official title is known. */
  const lang = (text: string) => (locale === "en" && /\p{Script=Han}/u.test(text) ? "zh-CN" : undefined);
  return {
    locale,
    words: lawReportWords(locale),
    to: (path: string) => localizedPath(path, locale),
    lang,
    /** Facts from the record among the page's own words. */
    marked: (facts: string[]) =>
      facts.map((fact) =>
        lang(fact) ? (
          <span key={fact} lang={lang(fact)}>
            {fact}
          </span>
        ) : (
          fact
        ),
      ),
  };
}

/** Over a page that keeps the site's tab bar: the way back to the laws, on a phone in the bar that stays. */
export function Top() {
  const { locale } = useLawReports();
  const back = <BackButton to="/policies" />;
  return (
    <>
      <ListBar leading={back} center={null} actions={<SearchButton locale={locale} words={wordsFor(locale)} />} locale={locale} words={wordsFor(locale)} />
      <div className="hidden lg:block">{back}</div>
    </>
  );
}

/** A document's name, with which part of it this is. */
export function Name({ title, part }: { title: string; part: string | null }) {
  const { lang } = useLawReports();
  return (
    <>
      <span lang={lang(title)}>{title}</span>
      {part && <span className="ml-2 whitespace-nowrap text-[13px] font-normal text-ink-4">{part}</span>}
    </>
  );
}

/** Under a list whose rest is still missing; without scripts it leads on to the rest. */
export function Rest({ failed, next }: { failed: boolean; next: string | null }) {
  const { words } = useLawReports();
  const { pathname, search } = useLocation();
  if (next === null) return null;
  const onward = new URLSearchParams(search);
  onward.set("cursor", next);
  return (
    <>
      <p role="status" className="num text-[15px] leading-[22px] text-ink-3">
        {failed && words.restUnread}
      </p>
      <noscript>
        <a href={`${pathname}?${onward}`} className="text-[15px] font-semibold text-accent">
          {words.goOn}
        </a>
      </noscript>
    </>
  );
}

/** Something that is not here any more, that the address asks for wrongly, or that could not be read; and the way on to `list`. */
export function PolicyError({ list = "/policies" }: { list?: "/policies" | "/policies/reports" }) {
  const error = useRouteError();
  useNotAPageView();
  const { locale, words, to } = useLawReports();
  const status = isRouteErrorResponse(error) ? error.status : 503;
  const site = wordsFor(locale);
  const [title, text] =
    status === 400
      ? [words.badFilter, words.badFilterText]
      : status === 404 || status === 410
        ? [words.missing, words.missingText]
        : unreached(error)
          ? [site.unreached, site.unreachedBody]
          : [site.unavailable, site.unavailableBody];
  return (
    <Stopped title={title} text={text} retry={status < 500 ? null : "here"}>
      <Link reloadDocument to={to(list)} className={`${ACTION} bg-surface text-ink shadow-[var(--shadow-card)]`}>
        {list === "/policies" ? words.toLaws : words.toReports}
      </Link>
    </Stopped>
  );
}
