// One button between light and dark, from whatever shows now. Until it hydrates, the boot script in the document
// head answers its taps (THEME_BOOT_SCRIPT, data-theme-toggle), so it works from the first paint. "跟随系统" stays
// on the 我的 page. On desktops it carries a visible tooltip; `compact` is the round icon of the phone top row.
import { useEffect, useState } from "react";
import { applyTheme, resolvedTheme, setThemePreference, type ThemePreference, useThemePreference } from "../../app/lib/local-state.ts";
import type { Words } from "../i18n/locale.ts";
import { Icon } from "./icons.tsx";

export function ThemeToggle({ words, compact = false }: { words: Words; compact?: boolean }) {
  const pref = useThemePreference();
  const [shown, setShown] = useState<"light" | "dark" | null>(null);
  useEffect(() => {
    (window as Window & { __ampThemeReady?: boolean }).__ampThemeReady = true;
  }, []);
  useEffect(() => {
    setShown(resolvedTheme(pref ?? null));
    if (pref) return;
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const follow = () => setShown(resolvedTheme(null));
    media.addEventListener("change", follow);
    return () => media.removeEventListener("change", follow);
  }, [pref]);
  const toggle = () => {
    const next: ThemePreference = (shown ?? resolvedTheme(pref ?? null)) === "dark" ? "light" : "dark";
    const apply = () => {
      setThemePreference(next);
      applyTheme(next, false);
      setShown(next);
    };
    const doc = document as Document & { startViewTransition?: (callback: () => void) => unknown };
    if (doc.startViewTransition && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) doc.startViewTransition(apply);
    else apply();
  };
  const label = shown === "dark" ? words.toLight : words.toDark;
  const icon = <Icon name={shown === "dark" ? "sun" : "moon"} size={compact ? 19 : 17} />;
  if (compact)
    return (
      <button
        type="button"
        data-theme-toggle=""
        onClick={toggle}
        aria-label={label}
        title={label}
        className="grid size-10 shrink-0 place-items-center rounded-full text-ink-3 transition-colors active:bg-bg-sunk"
      >
        {icon}
      </button>
    );
  return (
    <span className="group/theme relative inline-flex">
      <button
        type="button"
        data-theme-toggle=""
        onClick={toggle}
        aria-label={label}
        className="flex size-10 items-center justify-center rounded-control border border-line bg-surface text-ink-3 transition-colors hover:text-ink"
      >
        {icon}
      </button>
      <span
        aria-hidden="true"
        className="pointer-events-none absolute right-0 top-[calc(100%+6px)] z-50 whitespace-nowrap rounded-control bg-ink px-2 py-1 text-[12px] text-bg opacity-0 shadow-[var(--shadow-pop)] transition-opacity duration-150 group-hover/theme:opacity-100 group-has-[:focus-visible]/theme:opacity-100"
      >
        {label}
      </span>
    </span>
  );
}
