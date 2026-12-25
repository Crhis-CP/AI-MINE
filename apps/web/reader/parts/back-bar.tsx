// What stands over a page that is read by itself, without anything of its own beside the way back: the phone's bar that
// stays, and on a wide screen the way back alone.
import type { ReactNode } from "react";
import { useLocation } from "react-router";
import { type Locale, localeOf, wordsFor } from "../i18n/locale.ts";
import { Icon } from "../shell/icons.tsx";
import { ThemeToggle } from "../shell/ThemeToggle.tsx";
import { BackButton, type Parent } from "./back.tsx";
import { shareWords } from "./share.tsx";

/** The phone's top row on a page read without the tab bar: the way back, light or dark, and everything else. */
export function PhoneBar({ back, moreLabel, onMore, locale }: { back: ReactNode; moreLabel: string; onMore: () => void; locale: Locale }) {
  return (
    <div
      data-phone-bar=""
      className="sticky top-0 z-30 -mx-4 flex h-12 items-center gap-1.5 border-b border-line-soft bg-bg/80 px-4 backdrop-blur-xl backdrop-saturate-150 lg:hidden"
    >
      {back}
      <span className="flex-1" />
      <ThemeToggle words={wordsFor(locale)} />
      <button type="button" aria-label={moreLabel} onClick={onMore} className="press -mr-1 grid size-11 place-items-center rounded-full text-ink-3">
        <Icon name="more" size={22} />
      </button>
    </div>
  );
}

/** Back to where the reader came from, or to `to` where they came straight here; on a phone in a bar that stays. */
export function BackBar({ onMore, ...parent }: Parent & { onMore: () => void }) {
  const locale = localeOf(useLocation().pathname);
  return (
    <>
      <PhoneBar back={<BackButton {...parent} />} moreLabel={shareWords(locale).more} onMore={onMore} locale={locale} />
      <div className="hidden lg:block">
        <BackButton {...parent} />
      </div>
    </>
  );
}
