// Small parts every page shares: a thin line while a navigation takes a moment, and a "back to top" button once
// the reader is a screen or so down. Both stay still when the system asks for reduced motion.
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

export function BackToTop() {
  const words = wordsFor(localeOf(useLocation().pathname));
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const onScroll = () => setShown(window.scrollY > window.innerHeight * 1.2);
    onScroll();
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
      className={`fixed bottom-[calc(70px+env(safe-area-inset-bottom))] right-4 z-30 flex size-11 items-center justify-center rounded-full border border-line bg-surface text-ink-2 shadow-[var(--shadow-soft)] transition-all duration-200 hover:text-ink motion-reduce:transition-none lg:bottom-6 lg:right-6 ${
        shown ? "translate-y-0 opacity-100" : "pointer-events-none translate-y-2 opacity-0"
      }`}
    >
      <Icon name="arrowUp" size={18} />
    </button>
  );
}
