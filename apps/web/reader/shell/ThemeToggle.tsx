// One button between light and dark, from whatever shows now. Until it hydrates, the boot script in the document
// head answers its taps (THEME_BOOT_SCRIPT, data-theme-toggle), so it works from the first paint. "跟随系统" stays
// on the 设置 page. A round icon: in the phone top rows and, on desktops, on the 外观 row of the header's "更多" menu.
import { useEffect, useState } from "react";
import { applyTheme, resolvedTheme, setThemePreference, type ThemePreference, useThemePreference } from "../../app/lib/local-state.ts";
import type { Words } from "../i18n/locale.ts";
import { Icon } from "./icons.tsx";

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
  const icon = <Icon name={shown === "dark" ? "sun" : "moon"} size={19} />;
  return (
    <button
      type="button"
      data-theme-toggle=""
      onClick={toggle}
      aria-label={label}
      title={label}
      className="grid size-11 shrink-0 place-items-center rounded-full text-ink-3 transition-colors hover:text-ink active:bg-bg-sunk lg:size-10"
    >
      {icon}
    </button>
  );
}
