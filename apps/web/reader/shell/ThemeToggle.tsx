// One button between light and dark, from whatever shows now. Until it hydrates, the boot script in the document
// head answers its taps (THEME_BOOT_SCRIPT, data-theme-toggle), so it works from the first paint. "跟随系统" stays
// on the 设置 page, which turns the site over in the same way. A round icon: in the phone top rows and, on desktops, on the 外观 row of the header's "更多" menu.
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { applyTheme, resolvedTheme, setThemePreference, type ThemePreference, useThemePreference } from "../lib/local-state.ts";
import type { Words } from "../i18n/locale.ts";
import { still } from "../lib/motion.ts";
import { Faces } from "../parts/motion.tsx";
import { Icon } from "./icons.tsx";

/** Turns the site over to light, dark or what the device says (null), and remembers it. */
export function turnTheme(next: ThemePreference, then?: () => void): void {
  const theme = resolvedTheme(next);
  const apply = () => {
    setThemePreference(next);
    applyTheme(theme, next === null);
    then?.();
  };
  const root = document.documentElement;
  const doc = document as Document & { startViewTransition?: (callback: () => void) => { finished: Promise<unknown>; skipTransition(): void } };
  if (!doc.startViewTransition || still() || root.dataset.theme === theme) {
    apply();
    return;
  }
  // The whole page goes over in one fade; nothing on it changes colour at a pace of its own (styles/motion.css).
  root.dataset.turning = "";
  const fade = doc.startViewTransition(() => flushSync(apply));
  // Until it is over the page is a picture; a press ends it there and then, and reaches what lies under it.
  const press = () => fade.skipTransition();
  const reach = (event: MouseEvent) => {
    if (event.target === root) document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>("a, button, summary, label")?.click();
  };
  window.addEventListener("pointerdown", press, true);
  window.addEventListener("click", reach, true);
  const settled = () => {
    delete root.dataset.turning;
    window.removeEventListener("pointerdown", press, true);
    // The click of a press that ended it comes after.
    setTimeout(() => window.removeEventListener("click", reach, true), 500);
  };
  fade.finished.then(settled, settled);
}

export function ThemeToggle({ words }: { words: Words }) {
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
    const next = (shown ?? resolvedTheme(pref ?? null)) === "dark" ? "light" : "dark";
    turnTheme(next, () => setShown(next));
  };
  const label = shown === "dark" ? words.toLight : words.toDark;
  return (
    <button
      type="button"
      data-theme-toggle=""
      onClick={toggle}
      aria-label={label}
      title={label}
      className="grid size-11 shrink-0 place-items-center rounded-full press text-ink-3 hover:text-ink lg:size-10"
    >
      {/* Which of the two shows is the document's own answer (styles/motion.css), so it is right from the first paint. */}
      <Faces className="faces-theme" off={<Icon name="moon" size={19} />} lit={<Icon name="sun" size={19} />} />
    </button>
  );
}
