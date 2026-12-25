// What stands around a law page's own content (TASK-1071): the way back and the phone's bar over it, jumping to a
// section, and what is said when there is nothing to show.
import { useEffect } from "react";
import { isRouteErrorResponse, useLocation, useRevalidator, useRouteError } from "react-router";
import { apiFetch } from "../../app/lib/http.ts";
import { useNotAPageView } from "../../app/lib/visit-beacon.ts";
import { localeOf, localizedPath, wordsFor } from "../i18n/locale.ts";
import { PhoneBar } from "../item/tools.tsx";
import { titled } from "../lib/meta.ts";
import { goToPart, point } from "../lib/scroll.ts";
import { BackButton } from "../parts/back.tsx";
import { Link } from "../parts/link.tsx";
import { ACTION } from "../parts/phone-actions.tsx";
import { shareWords } from "../parts/share.tsx";
import { unreached, useMending } from "../shell/Offline.tsx";
import { useLawView } from "./view.tsx";
import { type LawWords, lawWords } from "./words.ts";

/** Back to where the reader came from, or to `to` where they came straight here; on a phone in a bar that stays. */
export function BackBar({ to, name, onMore }: { to: string; name?: string; onMore: () => void }) {
  const { locale } = useLawView();
  return (
    <>
      <PhoneBar back={<BackButton to={to} name={name} />} moreLabel={shareWords(locale).more} onMore={onMore} locale={locale} />
      <div className="hidden lg:block">
        <BackButton to={to} name={name} />
      </div>
    </>
  );
}

/** Jumping lands on the section and takes the keyboard along. */
export function jumpTo(id: string): void {
  const part = document.getElementById(id);
  if (!part) return;
  goToPart(id);
  point(part);
  part.focus({ preventScroll: true });
}

const AWAY = 60_000,
  WHILE_OPEN = 5 * 60_000;
/**
 * A page left open does not go on saying what the site no longer says: when the reader comes back to it, and now and then
 * while they are on it, `path` is asked again, and the page is read afresh once the answer has another `version` or is
 * gone. No answer changes nothing.
 */
export function useStillTrue(path: string, version: string) {
  const { revalidate } = useRevalidator();
  useEffect(() => {
    let asked = Date.now();
    const leaving = new AbortController();
    const ask = async () => {
      if (document.visibilityState !== "visible" || Date.now() - asked < AWAY) return;
      asked = Date.now();
      try {
        const response = await apiFetch(path, { cache: "no-cache", signal: AbortSignal.any([leaving.signal, AbortSignal.timeout(15_000)]) });
        const { content_version } = response.ok ? ((await response.json()) as { content_version?: string }) : { content_version: version };
        if (response.status === 404 || response.status === 410 || content_version !== version) void revalidate();
      } catch {}
    };
    document.addEventListener("visibilitychange", ask);
    const timer = setInterval(ask, WHILE_OPEN);
    return () => {
      leaving.abort();
      document.removeEventListener("visibilitychange", ask);
      clearInterval(timer);
    };
  }, [path, version, revalidate]);
}

/** Something that was never here, was taken down, or could not be read: what happened, and the way on to `to`; a list has its own over it. */
export function LawError({ missing, to }: { missing?: (words: LawWords) => [title: string, text: string]; to?: string }) {
  const error = useRouteError();
  const { pathname, search } = useLocation();
  useNotAPageView();
  const locale = localeOf(pathname),
    words = lawWords(locale);
  const status = isRouteErrorResponse(error) ? error.status : 503;
  const { unreached: noNetwork, unreachedBody, unavailable, unavailableBody } = wordsFor(locale);
  const cut = unreached(error);
  const { busy, again } = useMending(cut);
  const [title, text] =
    status === 410
      ? [words.withdrawn, words.withdrawnText]
      : missing && (status === 404 || status === 400)
        ? missing(words)
        : cut
          ? [noNetwork, unreachedBody]
          : [unavailable, unavailableBody];
  return (
    <div className="mx-auto max-w-[520px] px-2 py-14 text-center lg:py-24">
      <title>{titled(title)}</title>
      <meta name="robots" content="noindex" />
      <h1 className="text-[22px] font-bold leading-[30px]">{title}</h1>
      <p className="mt-2 text-[15px] leading-6 text-ink-3">{text}</p>
      <div className="mt-7 flex flex-wrap justify-center gap-3">
        {status >= 500 && (
          // The same address read afresh: it works before the page's scripts do.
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
            {words.retry}
          </a>
        )}
        {to && (
          <Link reloadDocument to={localizedPath(to, locale)} className={`${ACTION} bg-surface text-ink shadow-[var(--shadow-card)]`}>
            {words.toLaws}
          </Link>
        )}
      </div>
    </div>
  );
}
