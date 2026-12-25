// Small parts the news lists share (TASK-0906), the old reader's (app/components/ui/Tabs.tsx PillTabs,
// Presence.tsx Collapse, Page.tsx EmptyState, IntentLink.tsx) with the same markup. Addresses are Chinese site paths;
// each part puts them in the page's language.
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { useLocation, useNavigation } from "react-router";
import { fill, type Locale, localizedPath } from "../i18n/locale.ts";
import { still } from "../lib/motion.ts";
import { Link } from "../parts/link.tsx";
import { Glide } from "../parts/motion.tsx";
import { Icon } from "../shell/icons.tsx";
import type { FeedWords } from "./words.ts";

export function EmptyState({ title, children, action }: { title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      <div className="text-[15px] font-semibold text-ink-2">{title}</div>
      {children && <p className="mt-1.5 max-w-sm text-[13px] leading-relaxed text-ink-4">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** The white thumb under the chosen option of a switch, the same on every switch of the site. */
export const THUMB = "rounded-full bg-surface shadow-[var(--shadow-thumb)] ring-1 ring-line dark:bg-raised";

const SIZES = {
  // As tall as a finger needs, edge to edge: the track's margin is inside each option (TASK-1043).
  lg: "h-11 px-[17px] text-[15px]",
  /** Many of them in a panel, on a wide screen. */
  md: "h-9 px-4 text-[15px]",
} as const;

/** On a wide screen, over the end of a track that has more to that side. */
const ARROW =
  "float absolute inset-y-0 z-10 my-auto hidden size-9 place-items-center rounded-full bg-surface text-ink-3 shadow-[var(--shadow-thumb)] ring-1 ring-line hover:text-ink lg:grid dark:bg-raised";

export type PillLink = { key: string; label: ReactNode; to: string };
export type PillChoice = { key: string; label: ReactNode };

/**
 * The site's switch control: a grey pill track with a white thumb that glides to the chosen option. Links when the
 * options lead somewhere, otherwise buttons that call `onSelect`; the thumb goes with the press, before the page has been
 * read. Scrolls sideways when it runs out of room. With `stretch` its options share the whole row on a phone.
 */
export function PillTabs({
  items,
  active: standing,
  onSelect,
  layoutId,
  size = "md",
  stretch = false,
  replace = false,
  label,
  locale,
  words,
}: {
  items: PillLink[] | PillChoice[];
  active: string;
  onSelect?: (key: string) => void;
  layoutId: string;
  size?: keyof typeof SIZES;
  stretch?: boolean;
  /** The choice is no step of its own for the browser's Back. */
  replace?: boolean;
  label?: string;
  locale: Locale;
  words: FeedWords;
}) {
  const { pathname } = useLocation();
  const asked = useNavigation().location;
  const aim = asked && (items as PillLink[]).find((item) => item.to && localizedPath(item.to, locale) === asked.pathname + asked.search);
  const active = aim ? aim.key : standing;
  const wrapper = useRef<HTMLDivElement>(null),
    viewport = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ overflow: false, left: false, right: false });
  useLayoutEffect(() => {
    const el = viewport.current,
      outer = wrapper.current;
    if (!el || !outer) return;
    if (!items.length) {
      setScroll({ overflow: false, left: false, right: false });
      return;
    }
    const measure = () =>
      setScroll({ overflow: el.scrollWidth > outer.clientWidth + 2, left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    observer.observe(outer);
    const track = el.querySelector("[data-pill-track]");
    if (track) observer.observe(track);
    el.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", measure);
    };
  }, [items.length]);
  /** Brings an option into sight, with something of its neighbours beside it, clear of the arrows. */
  const show = (option: HTMLElement | null | undefined, behavior: ScrollBehavior) => {
    const el = viewport.current;
    if (!el || !option || el.scrollWidth <= el.clientWidth) return;
    const room = 40;
    const left = option.offsetLeft - room,
      right = option.offsetLeft + option.offsetWidth + room - el.clientWidth;
    const to = el.scrollLeft > left ? left : el.scrollLeft < right ? right : null;
    if (to !== null) el.scrollTo({ left: to, behavior: still() ? "instant" : behavior });
  };
  const first = useRef(true);
  // biome-ignore lint/correctness/useExhaustiveDependencies: what is chosen is brought into sight when the choice moves.
  useLayoutEffect(() => {
    show(viewport.current?.querySelector<HTMLElement>("[data-chosen]"), first.current ? "instant" : "smooth");
    first.current = false;
  }, [active]);
  const move = (direction: number) => {
    const el = viewport.current;
    if (!el) return;
    el.scrollBy({
      left: direction * Math.max(160, el.clientWidth * 0.7),
      behavior: still() ? "instant" : "smooth",
    });
  };
  const name = label ?? words.options;
  const links = items.some((t) => "to" in t);
  const Track = links ? "nav" : "div";
  return (
    <div ref={wrapper} className="relative flex max-w-full">
      <div ref={viewport} className={`scrollbar-none min-w-0 max-w-full overflow-x-auto ${stretch ? "max-lg:flex-1" : ""}`}>
        <Track
          data-pill-track=""
          data-glide-track=""
          aria-label={label}
          role={links ? undefined : "group"}
          // A keyboard's next option; what a pointer presses does not move from under it.
          onFocus={({ target }: { target: HTMLElement }) => target.matches(":focus-visible") && show(target, "smooth")}
          className={`relative inline-flex w-max rounded-full bg-bg-sunk ring-1 ring-inset ring-line-soft dark:bg-bg-muted/60 ${size === "lg" ? "" : "gap-0.5 p-[3px]"} ${stretch ? "max-lg:min-w-full max-lg:*:flex-1" : ""}`}
        >
          {items.map((t) => {
            const on = t.key === active;
            const cls = `relative inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-full font-medium outline-offset-1 press ${SIZES[size]} ${on ? "text-ink" : "text-ink-3 hover:text-ink"}`;
            const inner = (
              <>
                {on && <Glide id={layoutId} className={`${THUMB} ${size === "lg" ? "inset-[3px]" : "inset-0"}`} />}
                <span className="relative z-[1] inline-flex items-center gap-1">{t.label}</span>
              </>
            );
            const to = "to" in t && localizedPath(t.to, locale);
            return to ? (
              <Link
                key={t.key}
                to={to}
                replace={replace}
                // Another page starts at its top; the same one stays where it is.
                preventScrollReset={to.split("?")[0] === pathname}
                aria-current={on ? "page" : undefined}
                data-chosen={on ? "" : undefined}
                className={cls}
              >
                {inner}
              </Link>
            ) : (
              <button key={t.key} type="button" aria-pressed={on} data-chosen={on ? "" : undefined} onClick={() => onSelect?.(t.key)} className={cls}>
                {inner}
              </button>
            );
          })}
        </Track>
      </div>
      {scroll.overflow &&
        (["left", "right"] as const).map((side) => (
          <button
            key={side}
            type="button"
            aria-label={fill(side === "left" ? words.scrollLeft : words.scrollRight, { label: name })}
            disabled={!scroll[side]}
            data-on={scroll[side]}
            onClick={() => move(side === "left" ? -1 : 1)}
            className={`${ARROW} ${side === "left" ? "left-0" : "right-0"}`}
          >
            <Icon name={side === "left" ? "chevronLeft" : "chevronRight"} size={18} />
          </button>
        ))}
    </div>
  );
}
