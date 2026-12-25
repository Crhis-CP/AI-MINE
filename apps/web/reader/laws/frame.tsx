// What stands in a law page's place when there is nothing to show (TASK-1071).
import { isRouteErrorResponse, useLocation, useRouteError } from "react-router";
import { useNotAPageView } from "../lib/visit-beacon.ts";
import { localeOf, localizedPath, wordsFor } from "../i18n/locale.ts";
import { Link } from "../parts/link.tsx";
import { ACTION } from "../parts/phone-actions.tsx";
import { Stopped } from "../parts/retry.tsx";
import { unreached } from "../shell/Offline.tsx";
import { type LawWords, lawWords } from "./words.ts";

/** Something that was never here, was taken down, or could not be read: what happened, and the way on to `to`; a list has its own over it. */
export function LawError({ missing, to }: { missing?: (words: LawWords) => [title: string, text: string]; to?: string }) {
  const error = useRouteError();
  const { pathname } = useLocation();
  useNotAPageView();
  const locale = localeOf(pathname),
    words = lawWords(locale);
  const status = isRouteErrorResponse(error) ? error.status : 503;
  const { unreached: noNetwork, unreachedBody, unavailable, unavailableBody } = wordsFor(locale);
  const cut = unreached(error);
  const [title, text] =
    status === 410
      ? [words.withdrawn, words.withdrawnText]
      : missing && (status === 404 || status === 400)
        ? missing(words)
        : cut
          ? [noNetwork, unreachedBody]
          : [unavailable, unavailableBody];
  return (
    <Stopped title={title} text={text} retry={status < 500 ? null : cut ? "here" : "afresh"}>
      {to && (
        <Link reloadDocument to={localizedPath(to, locale)} className={`${ACTION} bg-surface text-ink shadow-[var(--shadow-card)]`}>
          {words.toLaws}
        </Link>
      )}
    </Stopped>
  );
}
