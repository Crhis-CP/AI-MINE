// Small parts every page shares: a thin line while a navigation takes a moment, and a "back to top" button for a
// reader who turns back a screen or so down. Both stay still when the system asks for reduced motion.
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigation } from "react-router";
import { scrollBehavior } from "../../app/lib/motion.ts";
import { localeOf, wordsFor } from "../i18n/locale.ts";
import { Icon } from "./icons.tsx";

export function NavigationProgress() {
  const active = useNavigation().state === "loading";
  const [visible, setVisible] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (active) timer.current = setTimeout(() => setVisible(true), 150);
    else setVisible(false);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [active]);
  return (
    <div className="pointer-events-none fixed inset-x-0 top-0 z-[60] h-[2px] overflow-hidden" aria-hidden="true">
      <div
        className="h-full origin-left bg-accent"
        style={{
          transform: `scaleX(${visible ? 0.85 : active ? 0 : 1})`,
          opacity: visible ? 1 : 0,
          transition: visible ? "transform 2.4s cubic-bezier(0.1, 0.7, 0.2, 1), opacity 120ms" : "transform 200ms, opacity 300ms 120ms",
        }}
      />
    </div>
  );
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
    const onScroll = () => {
      const y = window.scrollY;
      if (y <= window.innerHeight * 1.2) setShown(false);
      else if (Math.abs(y - last) <= 6) return;
      else setShown(y < last);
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
      onClick={() => window.scrollTo({ top: 0, behavior: scrollBehavior() })}
      className={`glass fixed bottom-[calc(84px+env(safe-area-inset-bottom))] left-1/2 z-30 -ml-[22px] flex size-11 items-center justify-center rounded-full text-ink-2 transition-all duration-200 hover:text-ink motion-reduce:transition-none lg:bottom-6 lg:left-auto lg:right-6 lg:ml-0 ${
        shown ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-2 opacity-0"
      }`}
    >
      <Icon name="arrowUp" size={18} />
    </button>
  );
}
