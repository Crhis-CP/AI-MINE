// The search field of a list, on the page the list is on: what is under it answers while the reader types, in the
// address it already has; without scripts the field is a form like any other.
import { useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { localeOf, localizedPath } from "../i18n/locale.ts";
import { listOf, useAskedPath } from "../lib/asked.ts";
import { Icon } from "../shell/icons.tsx";
import { useRetrying } from "../shell/Offline.tsx";
import { usePresence } from "./motion.tsx";

/** Long enough for a word to be finished, too short to be waited for. */
const PAUSE = 280;

const SIZES = {
  /** What the page is there for. */
  lg: { field: "h-13 pl-[52px] pr-13 text-[17px]", icon: "left-5", clear: "right-1" },
  /** Beside other controls. */
  md: { field: "h-11 pl-11 pr-11 text-[16px] lg:text-[15px]", icon: "left-4", clear: "right-0" },
} as const;

export function SearchField({
  q,
  pathOf,
  size = "lg",
  label,
  clearLabel,
  longest,
  found,
}: {
  /** What the address asks for; one on its way counts already. */
  q: string;
  /** The list's Chinese site path under other words, or under none. */
  pathOf: (q: string) => string;
  size?: keyof typeof SIZES;
  label: string;
  clearLabel: string;
  longest: number;
  /** What came of the search, read out as the list changes. */
  found: string | null;
}) {
  const { pathname } = useLocation();
  const locale = localeOf(pathname);
  const navigate = useNavigate();
  const [list = "", kept] = pathOf("").split("?");
  const leaving = listOf(useAskedPath()) !== listOf(pathname);
  const field = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const [text, setText] = useState(q);
  /** What this field asked for last; an address that says something else was reached another way, and the field follows. */
  const asked = useRef(q);
  useEffect(() => {
    if (q === asked.current) return;
    asked.current = q;
    setText(q);
  }, [q]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const latest = useRef({ q, pathOf, leaving });
  latest.current = { q, pathOf, leaving };
  const ask = (value: string) => {
    clearTimeout(timer.current);
    const next = value.trim();
    asked.current = next;
    // The last letters must not call off the way to what was pressed after them.
    const { q, pathOf, leaving } = latest.current;
    if (leaving || next === q) return;
    void navigate(localizedPath(pathOf(next), locale), { replace: true, preventScrollReset: true });
  };
  // One that was held back while there was no network goes when it is there again.
  useRetrying(text.trim() !== q, () => asked.current !== q && ask(asked.current));
  const askSoon = (value: string) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => ask(value), PAUSE);
  };
  const clear = usePresence<HTMLButtonElement>(text !== "");
  const look = SIZES[size];
  return (
    <search className="min-w-0 flex-1">
      <form
        method="get"
        action={localizedPath(list, locale)}
        onSubmit={(event) => {
          event.preventDefault();
          ask(text);
        }}
        className="relative"
      >
        {[...new URLSearchParams(kept)].map(([key, value]) => (
          <input key={key} type="hidden" name={key} value={value} />
        ))}
        <Icon name="search" size={size === "lg" ? 20 : 18} className={`pointer-events-none absolute top-1/2 -translate-y-1/2 text-ink-3 ${look.icon}`} />
        <input
          ref={field}
          type="search"
          name="q"
          value={text}
          maxLength={longest}
          aria-label={label}
          placeholder={label}
          autoComplete="off"
          enterKeyHint="search"
          onChange={(event) => {
            setText(event.currentTarget.value);
            // Letters on their way to becoming a Chinese word are not what is looked for.
            if (!(event.nativeEvent as InputEvent).isComposing) askSoon(event.currentTarget.value);
          }}
          onCompositionEnd={(event) => askSoon(event.currentTarget.value)}
          className={`w-full rounded-full border-0 bg-surface text-ink shadow-[var(--shadow-card)] outline-none ring-accent placeholder:text-ink-4 focus-visible:ring-2 [&::-webkit-search-cancel-button]:hidden ${look.field}`}
        />
        {clear.mounted && (
          <button
            ref={clear.ref}
            data-on={clear.on}
            type="button"
            aria-label={clearLabel}
            onClick={() => {
              setText("");
              ask("");
              field.current?.focus();
            }}
            className={`float absolute top-1/2 grid size-11 noscript:hidden -translate-y-1/2 place-items-center rounded-full text-ink-3 hover:text-ink ${look.clear}`}
          >
            <Icon name="close" size={18} />
          </button>
        )}
      </form>
      <p role="status" className="sr-only">
        {found}
      </p>
    </search>
  );
}
