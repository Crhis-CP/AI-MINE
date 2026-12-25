// Small parts every page shares: a thin line while a navigation takes a moment, and a "back to top" button for a
// reader who turns back a screen or so down. Both stay still when the system asks for reduced motion.
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigation } from "react-router";
import { localeOf, wordsFor } from "../i18n/locale.ts";
import { toTop } from "../lib/scroll.ts";
import { Icon } from "./icons.tsx";

/** The line itself, at the top of whatever lies uppermost. What answers at once needs none. */
export function LoadingLine({ active }: { active: boolean }) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!active) return setVisible(false);
    const timer = setTimeout(() => setVisible(true), 150);
    return () => clearTimeout(timer);
  }, [active]);
  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-[60] h-[2px] overflow-hidden" aria-hidden="true">
      <div
        className="h-full origin-left bg-accent"
        style={{
          transform: `scaleX(${visible ? 0.85 : active ? 0 : 1})`,
          opacity: visible ? 1 : 0,
          transition: visible
            ? "transform 2.4s cubic-bezier(0.1, 0.7, 0.2, 1), opacity var(--quick) ease"
            : active
              ? "none"
              : "transform var(--leave) ease, opacity var(--move) ease var(--quick)",
        }}
      />
    </div>
  );
}

/** Says the name of the page that has just come to someone who cannot see that it has. */
export function PageName() {
  const { pathname } = useLocation();
  const last = useRef(pathname);
  const [name, setName] = useState("");
  useEffect(() => {
    if (last.current === pathname) return;
    last.current = pathname;
    setName(document.title);
  }, [pathname]);
  return (
    <p aria-live="polite" className="sr-only">
      {name}
    </p>
  );
}

export function NavigationProgress() {
  return <LoadingLine active={useNavigation().state === "loading"} />;
}

/**
 * On the way down it would only lie over what is being read, so it comes when the reader turns back up. On a phone it
 * stands in the middle, clear of the arrows and buttons that end the lines.
 */
export function BackToTop() {
  const words = wordsFor(localeOf(useLocation().pathname));
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let last = window.scrollY;
    let height = document.documentElement.scrollHeight;
    const onScroll = () => {
      const y = window.scrollY;
      const grown = document.documentElement.scrollHeight !== height;
      height = document.documentElement.scrollHeight;
      if (y <= window.innerHeight * 1.2) setShown(false);
      else if (Math.abs(y - last) <= 6) return;
      // Where the page has become shorter and moved for that, the reader has not turned back.
      else if (!grown) setShown(y < last);
      last = y;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);
  return (
    <button
      type="button"
      aria-label={words.backToTop}
      tabIndex={shown ? undefined : -1}
      aria-hidden={shown ? undefined : true}
      onClick={() => {
        toTop();
        // The button goes; the keys go on from the top as well.
        const main = document.getElementById("main")!;
        main.tabIndex = -1;
        main.focus({ preventScroll: true });
      }}
      data-on={shown}
      className="to-top notice glass fixed bottom-[calc(84px+env(safe-area-inset-bottom))] left-1/2 z-30 -ml-[22px] flex size-11 items-center justify-center rounded-full text-ink-2 hover:text-ink lg:bottom-6 lg:left-auto lg:right-6 lg:ml-0"
    >
      <Icon name="arrowUp" size={18} />
    </button>
  );
}
