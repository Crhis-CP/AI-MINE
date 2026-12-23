// Small parts the news lists share (TASK-0906), the old reader's (app/components/ui/Tabs.tsx PillTabs,
// Presence.tsx Collapse, Page.tsx EmptyState, IntentLink.tsx) with the same markup. Addresses are Chinese site paths;
// each part puts them in the page's language.
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, type LinkProps, PrefetchPageLinks, useHref, useLocation } from "react-router";
import { useEntrance } from "../../app/lib/hydration.ts";
import { fill, type Locale, localizedPath } from "../i18n/locale.ts";
import { Icon } from "../shell/icons.tsx";
import type { FeedWords } from "./words.ts";

/** A press can anticipate navigation; hovering or scrolling past a link cannot. `to` is a site path in the page's language. */
export function IntentLink({ onPointerDown, onTouchStart, onTouchMove, onTouchEnd, onTouchCancel, ...props }: Omit<LinkProps, "prefetch"> & { to: string }) {
  const location = useLocation();
  const href = useHref(props.to);
  const [pressedOn, setPressedOn] = useState<string | null>(null);
  const target = new URL(href, "http://page.local");
  const shouldPrefetch =
    pressedOn === location.key && href.startsWith("/") && !href.startsWith("//") && target.pathname + target.search !== location.pathname + location.search;
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  const cancel = () => {
    clear();
    setPressedOn(null);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new target forgets the last press.
  useEffect(() => {
    cancel();
    return clear;
  }, [props.to]);
  return (
    <>
      <Link
        {...props}
        prefetch="none"
        onPointerDown={(event) => {
          onPointerDown?.(event);
          if (!event.defaultPrevented && event.pointerType !== "touch" && event.button === 0) setPressedOn(location.key);
        }}
        onTouchStart={(event) => {
          onTouchStart?.(event);
          if (event.defaultPrevented) return;
          clear();
          const key = location.key;
          timer.current = setTimeout(() => {
            timer.current = null;
            setPressedOn(key);
          }, 100);
        }}
        onTouchMove={(event) => {
          onTouchMove?.(event);
          cancel();
        }}
        onTouchEnd={(event) => {
          onTouchEnd?.(event);
          cancel();
        }}
        onTouchCancel={(event) => {
          onTouchCancel?.(event);
          cancel();
        }}
      />
      {shouldPrefetch && <PrefetchPageLinks page={href} />}
    </>
  );
}

/** A block that opens to its natural height and closes to nothing, with the old reader's enter and leave classes. */
export function Collapse({ open, children, duration = 240, className = "" }: { open: boolean; children: ReactNode; duration?: number; className?: string }) {
  const [phase, setPhase] = useState<"still" | "in" | "out" | "gone">(open ? "still" : "gone");
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (open) {
      setPhase("in");
      return;
    }
    setPhase((p) => (p === "gone" ? p : "out"));
    const timer = setTimeout(() => setPhase((p) => (p === "out" ? "gone" : p)), duration);
    return () => clearTimeout(timer);
  }, [open, duration]);
  if (!open && phase === "gone") return null;
  const motion = !open ? "anim-collapse-out" : phase === "in" ? "anim-collapse-in" : "";
  return (
    <div className={`grid grid-cols-[minmax(0,1fr)] ${className} ${motion}`.trim()} style={{ "--anim-ms": `${duration}ms` } as CSSProperties}>
      <div className="min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}

export function EmptyState({ title, children, action }: { title: ReactNode; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center px-6 py-14 text-center">
      <div className="text-[15px] font-semibold text-ink-2">{title}</div>
      {children && <p className="mt-1.5 max-w-sm text-[13px] leading-relaxed text-ink-4">{children}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/** Where each switch's thumb sat when it last left, relative to its track. */
const thumbs = new Map<string, { left: number; width: number; at: number }>();

function placeOf(el: HTMLElement) {
  const tab = el.getBoundingClientRect();
  const track = el.closest("[data-pill-track]")?.getBoundingClientRect();
  return { left: tab.left - (track?.left ?? 0), width: tab.width, at: Date.now() };
}

/** The white thumb inside the chosen option: in place without scripts, gliding over from the last one when the choice moves. */
function Thumb({ id, inset }: { id: string; inset: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const entrance = useEntrance();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const now = placeOf(el);
    const prev = thumbs.get(id);
    const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (entrance && !reduce && prev && now.at - prev.at < 1000 && (prev.left !== now.left || prev.width !== now.width) && el.animate) {
      el.animate(
        [
          { transform: `translateX(${prev.left - now.left}px)`, width: `${prev.width}px` },
          { transform: "translateX(0)", width: `${now.width}px` },
        ],
        { duration: 300, easing: "cubic-bezier(0.25, 1, 0.5, 1)" },
      );
    }
    return () => {
      thumbs.set(id, placeOf(el));
    };
  }, [id, entrance]);
  return <span ref={ref} className={`absolute ${inset} rounded-full bg-surface shadow-[var(--shadow-thumb)] ring-1 ring-line dark:bg-raised`} />;
}

const SIZES = {
  // As tall as a finger needs, edge to edge: the track's margin is inside each option (TASK-1043).
  lg: "h-11 px-[17px] text-[15px]",
  md: "h-9 px-4 text-[14px]",
  sm: "h-8 px-3.5 text-[13px]",
  xs: "h-7 px-3 text-[12.5px]",
} as const;

export type PillLink = { key: string; label: ReactNode; to: string; resetScroll?: boolean };
export type PillChoice = { key: string; label: ReactNode };

/**
 * The site's switch control: a grey pill track with a white thumb that glides to the chosen option. Links when the
 * options lead somewhere, otherwise tabs that call `onSelect`. Scrolls sideways when it runs out of room. With
 * `stretch` its options share the whole row on a phone.
 */
export function PillTabs({
  items,
  active,
  onSelect,
  layoutId,
  size = "md",
  stretch = false,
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
  label?: string;
  locale: Locale;
  words: FeedWords;
}) {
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
  const move = (direction: number) => {
    const el = viewport.current;
    if (!el) return;
    el.scrollBy({
      left: direction * Math.max(160, el.clientWidth * 0.7),
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  };
  const name = label ?? words.options;
  const links = items.some((t) => "to" in t);
  const Track = links ? "nav" : "div";
  return (
    <div ref={wrapper} className="flex max-w-full items-center gap-1">
      {scroll.overflow && (
        <button
          type="button"
          aria-label={fill(words.scrollLeft, { label: name })}
          disabled={!scroll.left}
          onClick={() => move(-1)}
          className="hidden size-9 shrink-0 place-items-center rounded-full border border-line text-ink-3 disabled:opacity-30 lg:grid"
        >
          <Icon name="chevronLeft" size={18} />
        </button>
      )}
      <div ref={viewport} className={`scrollbar-none min-w-0 max-w-full overflow-x-auto ${stretch ? "max-lg:flex-1" : ""}`}>
        <Track
          data-pill-track=""
          aria-label={label}
          role={links ? undefined : "tablist"}
          className={`inline-flex w-max rounded-full bg-bg-sunk ring-1 ring-inset ring-line-soft dark:bg-bg-muted/60 ${size === "lg" ? "" : "gap-0.5 p-[3px]"} ${stretch ? "max-lg:min-w-full max-lg:*:flex-1" : ""}`}
        >
          {items.map((t) => {
            const on = t.key === active;
            const cls = `relative inline-flex shrink-0 select-none items-center justify-center whitespace-nowrap rounded-full font-medium outline-offset-1 transition-colors duration-150 active:scale-[0.98] ${SIZES[size]} ${on ? "text-ink" : "text-ink-3 hover:text-ink"}`;
            const inner = (
              <>
                {on && <Thumb id={layoutId} inset={size === "lg" ? "inset-[3px]" : "inset-0"} />}
                <span className="relative inline-flex items-center gap-1">{t.label}</span>
              </>
            );
            return "to" in t ? (
              <Link key={t.key} to={localizedPath(t.to, locale)} preventScrollReset={!t.resetScroll} aria-current={on ? "page" : undefined} className={cls}>
                {inner}
              </Link>
            ) : (
              <button key={t.key} type="button" role="tab" aria-selected={on} onClick={() => onSelect?.(t.key)} className={cls}>
                {inner}
              </button>
            );
          })}
        </Track>
      </div>
      {scroll.overflow && (
        <button
          type="button"
          aria-label={fill(words.scrollRight, { label: name })}
          disabled={!scroll.right}
          onClick={() => move(1)}
          className="hidden size-9 shrink-0 place-items-center rounded-full border border-line text-ink-3 disabled:opacity-30 lg:grid"
        >
          <Icon name="chevronRight" size={18} />
        </button>
      )}
    </div>
  );
}

/** The same address in the page's language, memoised for a component's lifetime of one locale. */
export function useLocalized(locale: Locale) {
  return useMemo(() => (to: string) => localizedPath(to, locale), [locale]);
}
