// Trying again what could not be read, and the page that stands where one could not be opened: one of each for the whole
// site.
import type { ReactNode } from "react";
import { useLocation } from "react-router";
import { localeOf, wordsFor } from "../i18n/locale.ts";
import { titled } from "../lib/meta.ts";
import { useMending } from "../shell/Offline.tsx";
import { TEXT_BUTTON } from "./buttons.ts";
import { ACTION } from "./phone-actions.tsx";

/**
 * Reads the page again in place; without scripts by its address. While something is `missing` it is also tried again by
 * itself. With `afresh` the browser opens the address anew, and whatever the page's scripts were holding is dropped.
 */
export function Retry({ missing = false, afresh = false, main = false }: { missing?: boolean; afresh?: boolean; main?: boolean }) {
  const { pathname, search } = useLocation();
  const { busy, vain, again } = useMending(missing);
  return (
    <a
      href={pathname + search}
      onClick={(event) => {
        if (afresh) return;
        event.preventDefault();
        again();
      }}
      data-waiting={busy}
      className={`waiting ${main ? `${ACTION} bg-accent text-accent-contrast` : TEXT_BUTTON}`}
    >
      <span key={vain} className={vain ? "nudge" : undefined}>
        {wordsFor(localeOf(pathname)).retry}
      </span>
    </a>
  );
}

/** In the place of a page that could not be opened: what happened, trying again where that can help, and the way on. */
export function Stopped({ title, text, retry, children }: { title: string; text: string; retry: "here" | "afresh" | null; children?: ReactNode }) {
  return (
    <div className="fade-in mx-auto max-w-[520px] px-2 py-14 text-center lg:py-24">
      <title>{titled(title)}</title>
      <meta name="robots" content="noindex" />
      <h1 className="text-[22px] font-bold leading-[30px]">{title}</h1>
      <p className="mt-2 text-[15px] leading-6 text-ink-3">{text}</p>
      <div className="mt-7 flex flex-wrap items-center justify-center gap-3">
        {retry && <Retry main missing={retry === "here"} afresh={retry === "afresh"} />}
        {children}
      </div>
    </div>
  );
}
