// The search field over the laws' lists (TASK-1071): the list under it answers while the reader types, in the address
// it already has; without scripts the field is a form like any other.
import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { usePresence } from "../parts/motion.tsx";
import { Icon } from "../shell/icons.tsx";
import { LAW_LISTS, type LawList, lawsPath } from "./address.ts";
import { useNarrowed } from "./top.tsx";
import { useLawView } from "./view.tsx";

/** Long enough for a word to be finished, too short to be waited for. */
const PAUSE = 280;

export function LawSearch({
  list,
  label,
  longest,
  found,
}: {
  list: Exclude<LawList, "changes">;
  label: string;
  longest: number;
  /** What came of the search, read out as the list under it changes. */
  found: string | null;
}) {
  const { words, to } = useLawView();
  const { filters } = useNarrowed(list);
  const navigate = useNavigate();
  const field = useRef<HTMLInputElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const stands = filters.q ?? "";
  const [text, setText] = useState(stands);
  /** What this field asked for last; an address that says something else was reached another way, and the field follows. */
  const asked = useRef(stands);
  useEffect(() => {
    if (stands === asked.current) return;
    asked.current = stands;
    setText(stands);
  }, [stands]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const latest = useRef(filters);
  latest.current = filters;
  const ask = (value: string) => {
    clearTimeout(timer.current);
    const q = value.trim();
    if (q === asked.current) return;
    asked.current = q;
    navigate(to(lawsPath(list, latest.current, { q })), { replace: true, preventScrollReset: true });
  };
  const askSoon = (value: string) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => ask(value), PAUSE);
  };
  const { q: _q, ...rest } = filters;
  const clear = usePresence<HTMLButtonElement>(text !== "");
  return (
    <search className="flex-1">
      <form
        method="get"
        action={to(LAW_LISTS[list])}
        onSubmit={(event) => {
          event.preventDefault();
          ask(text);
        }}
        className="relative"
      >
        {Object.entries(rest).map(([key, value]) => (
          <input key={key} type="hidden" name={key} value={value} />
        ))}
        <Icon name="search" size={20} className="pointer-events-none absolute left-5 top-1/2 -translate-y-1/2 text-ink-3" />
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
          className="h-13 w-full rounded-full border-0 bg-surface pl-[52px] pr-13 text-[17px] text-ink shadow-[var(--shadow-card)] outline-none ring-accent placeholder:text-ink-4 focus-visible:ring-2 [&::-webkit-search-cancel-button]:hidden"
        />
        {clear.mounted && (
          <button
            ref={clear.ref}
            data-on={clear.on}
            type="button"
            aria-label={words.clearSearch}
            onClick={() => {
              setText("");
              ask("");
              field.current?.focus();
            }}
            className="float absolute right-1 top-1/2 grid size-11 -translate-y-1/2 place-items-center rounded-full text-ink-3 hover:text-ink"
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
