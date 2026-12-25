// Keeping something to come back to: an article is saved, an event, a law or a set of rules is tracked; both stand under
// 追踪 and are kept in this browser only (app/lib/local-state.ts, tracking.ts). One button wherever something can be
// kept: it turns at once, says what it did, and what it took away can be put back.
import { useEffect, useRef } from "react";
import { useLocation } from "react-router";
import { getStarred, type SaveResult, toggleStar, useIsStarred } from "../../app/lib/local-state.ts";
import { noteMoved, type Place, refsOf, toggleTracked, useIsTracked } from "../../app/lib/tracking.ts";
import { type Locale, localeOf, wordsFor } from "../i18n/locale.ts";
import { takeAway } from "../saved/undo.ts";
import { storeMessage } from "../saved/words.ts";
import { TEXT_BUTTON } from "./buttons.ts";
import { Bookmark, Swap } from "./motion.tsx";
import { ACTION } from "./phone-actions.tsx";
import { useSay } from "./toast.tsx";

const WORDS = {
  zh: {
    save: "收藏",
    saved: "已收藏",
    unsave: "取消收藏",
    nowSaved: "已收藏，在“追踪”里能找到",
    notSaved: "已取消收藏",
    track: "追踪",
    tracked: "已在追踪",
    nowTracked: "已放进“追踪”，有新变化会排到最前",
    notTracked: "已取消追踪",
  },
  en: {
    save: "Save",
    saved: "Saved",
    unsave: "Remove from saved",
    nowSaved: "Saved; find it under Tracking",
    notSaved: "Removed from saved",
    track: "Track",
    tracked: "Tracking",
    nowTracked: "Added to Tracking; it comes first when it changes",
    notTracked: "No longer tracked",
  },
} as const satisfies Record<Locale, Record<string, string>>;
export const keepWords = (locale: Locale) => WORDS[locale];

export interface Keepable {
  type: "item" | "story" | "policy";
  id: string;
  /** How an event stands now, where the page knows; what comes after that is new to this reader. */
  place?: Place;
  /** The number a law had in the library before it was checked line by line; it may be tracked under that. */
  olderId?: string | null;
}

/** Says what came of a change to what is kept, with the way `back` where there is one; or why it could not be made. */
export function useTold() {
  const say = useSay();
  const locale = localeOf(useLocation().pathname);
  const tell = (result: SaveResult, said?: string, back?: () => SaveResult): void => {
    if (!result.ok) say(storeMessage(result.message, locale), { alert: true });
    else if (said) say(said, back && { action: { label: wordsFor(locale).undo, act: () => tell(back()) } });
  };
  return tell;
}

/** Whether it is kept, and what a press on its button does. */
export function useKeep({ type, id, place, olderId }: Keepable): [on: boolean, press: () => void] {
  const saved = useIsStarred(id),
    tracked = useIsTracked(id);
  const tell = useTold();
  const words = WORDS[localeOf(useLocation().pathname)];
  /** What this button took away: pressed again, it gives back the same, and does not begin anew. */
  const taken = useRef<{ id: string; back: () => SaveResult }>(null);
  useEffect(() => {
    if (olderId) noteMoved(olderId, id);
  }, [olderId, id]);
  const item = type === "item";
  const press = () => {
    const refs = item ? getStarred().filter((ref) => ref.type === type && ref.id === id) : refsOf(id);
    if (refs.length) {
      const { result, back } = takeAway(refs);
      taken.current = { id, back };
      return tell(result, item ? words.notSaved : words.notTracked, back);
    }
    const again = taken.current?.id === id && taken.current.back;
    tell(again ? again() : item ? toggleStar({ id }) : toggleTracked(id, place, type), item ? words.nowSaved : words.nowTracked);
  };
  return [item ? saved : tracked, press];
}

const LOOK = {
  /** What a page is mostly used for. */
  main: (on: boolean) => `${ACTION} ${on ? "bg-accent-soft text-accent-ink" : "bg-accent text-accent-contrast"}`,
  /** Beside the button that leads on. */
  second: (on: boolean) => `${ACTION} max-lg:px-4 ${on ? "bg-accent-soft text-accent-ink" : "bg-surface text-ink shadow-[var(--shadow-card)]"}`,
  /** In words, in a line of text buttons. */
  text: () => TEXT_BUTTON,
} as const;

/** `label` names what is tracked, where the page has a better word than 追踪; `short` is what a phone has room for. */
export function KeepButton({ look = "main", label, short, ...thing }: Keepable & { look?: keyof typeof LOOK; label?: string; short?: string }) {
  const words = WORDS[localeOf(useLocation().pathname)];
  const [on, press] = useKeep(thing);
  const item = thing.type === "item";
  const name = label ?? (item ? words.save : words.track);
  return (
    <button type="button" aria-pressed={on} onClick={press} className={LOOK[look](on)}>
      <Bookmark on={on} size={look === "text" ? 16 : 18} />
      <Swap id={on ? 1 : 0}>
        {on ? (
          item ? (
            words.saved
          ) : (
            words.tracked
          )
        ) : short ? (
          <>
            <span className="lg:hidden">{short}</span>
            <span className="max-lg:hidden">{name}</span>
          </>
        ) : (
          name
        )}
      </Swap>
    </button>
  );
}

/** The bookmark alone, beside a title: as large as `size` to the eye, and as large as a finger needs to the touch. */
export function KeepMark({ size = 26, ...thing }: Keepable & { size?: number }) {
  const words = WORDS[localeOf(useLocation().pathname)];
  const [on, press] = useKeep(thing);
  const name = on ? words.unsave : words.save;
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={name}
      title={name}
      onClick={press}
      style={{ width: size, height: size }}
      className={`press relative z-10 inline-flex shrink-0 items-center justify-center rounded-control before:absolute before:left-1/2 before:top-1/2 before:size-11 before:-translate-1/2 ${on ? "text-accent" : "text-ink-4 hover:bg-bg-sunk hover:text-ink-2"}`}
    >
      <Bookmark on={on} size={Math.round(size * 0.62)} />
    </button>
  );
}
