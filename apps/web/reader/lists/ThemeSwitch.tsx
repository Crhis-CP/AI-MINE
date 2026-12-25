import { useEffect, useState, type ReactNode } from "react";
import { useTr } from "../i18n/index.ts";
import { IconMonitor, IconMoon, IconSun } from "./icons.tsx";
import { applyTheme, resolvedTheme, setThemePreference, useThemePreference, type ThemePreference } from "../lib/local-state.ts";

type Choice = "dark" | "system" | "light";

const OPTIONS: Array<{ key: Choice; label: string; short: string; icon: ReactNode }> = [
  { key: "dark", label: "深色", short: "深色", icon: <IconMoon size={14} /> },
  { key: "system", label: "跟随系统", short: "自动", icon: <IconMonitor size={14} /> },
  { key: "light", label: "浅色", short: "浅色", icon: <IconSun size={14} /> },
];

/** Three-way appearance switch (dark / follow the system / light) with a sliding thumb; `labelled` shows the words too. */
export function ThemeSwitch({ className = "", labelled = false }: { className?: string; labelled?: boolean }) {
  const tr = useTr();
  const pref = useThemePreference();
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  const current: Choice = !mounted ? "system" : (pref ?? "system");
  const index = OPTIONS.findIndex((o) => o.key === current);

  const choose = (key: Choice) => {
    const nextPref: ThemePreference = key === "system" ? null : key;
    const apply = () => {
      setThemePreference(nextPref);
      applyTheme(resolvedTheme(nextPref), nextPref === null);
    };
    const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
    if (doc.startViewTransition && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) doc.startViewTransition(apply);
    else apply();
  };

  return (
    <div
      role="radiogroup"
      aria-label={tr("外观")}
      className={`relative grid grid-cols-3 rounded-full border border-line bg-bg-sunk p-[3px] ${labelled ? "h-12" : "h-[34px]"} ${className}`}
    >
      <span
        aria-hidden="true"
        className="absolute inset-y-[3px] left-[3px] w-[calc((100%-6px)/3)] rounded-full border border-line bg-surface shadow-[var(--shadow-card)] transition-transform duration-200 ease-[var(--ease-out-quart)]"
        style={{ transform: `translateX(${index * 100}%)` }}
      />
      {OPTIONS.map((o) => (
        <button
          key={o.key}
          type="button"
          role="radio"
          aria-checked={current === o.key}
          title={tr.maybe(o.label)}
          aria-label={tr.maybe(o.label)}
          onClick={() => choose(o.key)}
          className={`relative z-10 flex items-center justify-center gap-1 rounded-full transition-colors duration-150 ${labelled ? "text-[15px] before:absolute before:inset-x-0 before:-inset-y-1" : ""} ${current === o.key ? "text-ink" : "text-ink-4 hover:text-ink-2"}`}
        >
          {o.icon}
          {labelled && <span aria-hidden="true">{tr.maybe(o.short)}</span>}
        </button>
      ))}
    </div>
  );
}
