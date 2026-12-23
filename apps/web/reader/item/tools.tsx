// The reading page's tools (TASK-0903): the share menu and the share picture, the outline and where the reader is in
// it, the phone's reading toolbar and sheet, and the 宋体 switch. Rewritten from the old reader's Menu, Sheet,
// ReaderToolbar, SharePoster, ReadingFaceToggle and useCurrentSection, which the rewrite may not import. The event page
// (reader/story, TASK-1043) shares the menu, the sheet, the phone's top bar and the toast.
import {
  type CSSProperties,
  cloneElement,
  type KeyboardEvent as KeyPress,
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { copyText } from "../../app/lib/clipboard.ts";
import { setReadingFace, toggleStar, useIsStarred, useReadingFace } from "../../app/lib/local-state.ts";
import { fill, type Locale, wordsFor } from "../i18n/locale.ts";
import { PhoneActionBar } from "../parts/phone-actions.tsx";
import { Icon } from "../shell/icons.tsx";
import { ThemeToggle } from "../shell/ThemeToggle.tsx";
import type { ItemWords } from "./words.ts";

const reducedMotion = (): boolean => matchMedia("(prefers-reduced-motion: reduce)").matches;
const landing = (element: Element) => Number.parseFloat(getComputedStyle(element).scrollMarginTop) || 0;

/** Jump within this reading entry without adding another step to Back. */
function scrollToAnchor(id: string) {
  const target = document.getElementById(id);
  if (!target) return;
  target.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
  history.replaceState(history.state, "", `${location.pathname}${location.search}#${encodeURIComponent(id)}`);
}

/** The section the reader is in; at the page's end several short sections fit together, so keep the one chosen. */
export function useCurrentSection(ids: string[], watch: boolean, scope: string): [string | null, (id: string) => void] {
  const [current, setCurrent] = useState<string | null>(null);
  const jumped = useRef<{ id: string; landed: boolean } | null>(null);
  const key = [scope, ...ids].join("\u0000");
  useEffect(() => {
    jumped.current = null;
    if (!watch) {
      setCurrent(null);
      return;
    }
    const sections = key.split("\u0000").slice(1).filter(Boolean);
    let frame = 0;
    const update = () => {
      frame = 0;
      let at: string | null = null;
      for (const id of sections) {
        const element = document.getElementById(id);
        if (element && element.getBoundingClientRect().top <= landing(element) + 1) at = id;
      }
      const bottom = window.scrollY > 0 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      if (bottom) {
        at = jumped.current?.id ?? sections.at(-1) ?? null;
        if (jumped.current) jumped.current.landed = true;
      } else if (jumped.current?.landed) jumped.current = null;
      setCurrent(at);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    update();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const resized = new ResizeObserver(schedule);
    resized.observe(document.body);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      resized.disconnect();
    };
  }, [key, watch]);
  const go = (id: string) => {
    const element = document.getElementById(id);
    if (!element) return;
    const max = document.documentElement.scrollHeight - window.innerHeight;
    const destination = window.scrollY + element.getBoundingClientRect().top - landing(element);
    jumped.current = destination >= max - 1 ? { id, landed: false } : null;
    setCurrent(id);
    scrollToAnchor(id);
  };
  return [current, go];
}

/** The phone's top row on a page read without the tab bar: the way back, light or dark, and everything else. */
export function PhoneBar({ back, moreLabel, onMore, locale }: { back: ReactNode; moreLabel: string; onMore: () => void; locale: Locale }) {
  return (
    <div
      data-phone-bar=""
      className="sticky top-0 z-30 -mx-4 flex h-12 items-center gap-1.5 border-b border-line-soft bg-bg/80 px-4 backdrop-blur-xl backdrop-saturate-150 lg:hidden"
    >
      {back}
      <span className="flex-1" />
      <ThemeToggle words={wordsFor(locale)} />
      <button type="button" aria-label={moreLabel} onClick={onMore} className="-mr-1 grid size-11 place-items-center rounded-full text-ink-3">
        <Icon name="more" size={22} />
      </button>
    </div>
  );
}

/** A few words at the foot of the screen saying something was done; they leave by themselves. */
export function useToast(): [ReactNode, (text: string) => void] {
  const [toast, setToast] = useState<string | null>(null);
  useEffect(() => {
    if (!toast) return;
    // A sentence stays long enough to be read.
    const timer = setTimeout(() => setToast(null), toast.length > 12 ? 3600 : 1600);
    return () => clearTimeout(timer);
  }, [toast]);
  return [
    toast && (
      <div
        role="status"
        className="fixed bottom-[calc(80px+env(safe-area-inset-bottom))] left-1/2 z-50 w-max max-w-[calc(100%-32px)] -translate-x-1/2 rounded-panel bg-ink px-4 py-2 text-center text-[15px] leading-[22px] text-bg shadow-[var(--shadow-pop)] lg:bottom-8"
      >
        {toast}
      </div>
    ),
    setToast,
  ];
}

/**
 * Shares the link where the device has a share sheet (touch screens); elsewhere, or when that sheet fails, copies the
 * title and the link. A reader who closes the sheet has decided: nothing is copied behind their back.
 */
export async function shareOrCopy(title: string, url: string): Promise<"shared" | "copied" | "cancelled" | "failed"> {
  if (navigator.share && matchMedia("(pointer: coarse)").matches) {
    try {
      await navigator.share({ title, url });
      return "shared";
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return "cancelled";
    }
  }
  try {
    await copyText(`${title}\n${url}`);
    return "copied";
  } catch {
    return "failed";
  }
}

type Animatable = ReactElement<{ className?: string; style?: CSSProperties }>;

/** Mounts with the entrance class; on leaving stays for `duration` with the exit class (CSS keyframes in app.css). */
function Presence({ show, children, enter, exit, duration }: { show: boolean; children: Animatable; enter: string; exit: string; duration: number }) {
  const [phase, setPhase] = useState<"still" | "in" | "out" | "gone">(show ? "still" : "gone");
  const last = useRef<Animatable>(children);
  if (show) last.current = children;
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    if (show) {
      setPhase("in");
      return;
    }
    setPhase((p) => (p === "gone" ? p : "out"));
    const timer = setTimeout(() => setPhase((p) => (p === "out" ? "gone" : p)), duration);
    return () => clearTimeout(timer);
  }, [show, duration]);
  if (!show && phase === "gone") return null;
  const child = show ? children : last.current;
  const cls = !show ? exit : phase === "in" ? enter : "";
  return cloneElement(child, { className: `${child.props.className ?? ""} ${cls}`.trim() });
}

/**
 * A small dropdown anchored to its button; closes on an outside press, Escape, choosing an entry or moving on with Tab.
 * Opened by a key it is entered at once, and the arrows go through it. A round icon button with the panel under its
 * right end, unless the page gives the button (`className`) and the panel's place (`panel`).
 */
export function Menu({
  trigger,
  label,
  className,
  panel = "right-0 top-10 origin-top-right",
  children,
}: {
  trigger: ReactNode;
  label: string;
  className?: string;
  panel?: string;
  children: (close: () => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const byKey = useRef(false);
  const entries = () => [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  /** What had the focus goes with the panel: the button takes it back. */
  const close = useCallback(() => {
    if (ref.current?.contains(document.activeElement)) button.current?.focus();
    setOpen(false);
  }, []);
  const onArrow = (event: KeyPress) => {
    const all = entries(),
      at = all.indexOf(document.activeElement as HTMLElement);
    const step = { ArrowDown: at + 1, ArrowUp: at < 0 ? -1 : at - 1, Home: 0, End: -1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    if (open) return all.at(step % all.length)?.focus();
    byKey.current = true;
    setOpen(true);
  };
  // In the update that opens it, for the reason given in lib/reveal.ts.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only its opening moves the focus.
  useLayoutEffect(() => {
    if (open && byKey.current) entries()[0]?.focus();
    byKey.current = false;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && close();
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the keys belong to the menu's button and entries inside it.
    <div
      ref={ref}
      className="relative"
      onKeyDown={onArrow}
      onBlur={(event) => {
        if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(event) => {
          // A key's press has no point on the screen.
          byKey.current = event.detail === 0;
          setOpen(!open);
        }}
        className={
          className ??
          `inline-flex size-8 items-center justify-center rounded-control transition-colors ${open ? "bg-bg-sunk text-ink" : "text-ink-3 hover:bg-bg-sunk hover:text-ink"}`
        }
      >
        {trigger}
      </button>
      <Presence show={open} enter="anim-drop-in" exit="anim-drop-out" duration={140}>
        <div
          role="menu"
          className={`absolute z-50 min-w-[168px] overflow-hidden rounded-tile border border-line bg-raised py-1 shadow-[var(--shadow-pop)] ${panel}`}
        >
          {children(close)}
        </div>
      </Presence>
    </div>
  );
}

export function MenuItem({ icon, children, onSelect }: { icon?: ReactNode; children: ReactNode; onSelect: () => void }) {
  return (
    <button
      role="menuitem"
      type="button"
      onClick={onSelect}
      className="flex min-h-11 w-full items-center gap-2.5 whitespace-nowrap px-4 text-left text-[15px] text-ink-2 transition-colors hover:bg-bg-sunk hover:text-ink"
    >
      {icon && <span className="text-ink-4">{icon}</span>}
      {children}
    </button>
  );
}

/** A native modal (focus and Escape) shaped as a sheet on phones, which a downward drag closes. */
export function Sheet({ open, onClose, title, words, children }: { open: boolean; onClose: () => void; title: string; words: ItemWords; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const titleId = useId();
  const entrance = useRef<Animation | null>(null);
  const drag = useRef<{ start: number; y: number; time: number } | null>(null);
  const begin = useCallback((y: number) => {
    entrance.current?.cancel();
    drag.current = { start: y, y, time: performance.now() };
    if (dialog.current) dialog.current.style.transition = "none";
  }, []);
  const move = useCallback((y: number) => {
    if (!drag.current || !dialog.current) return;
    drag.current.y = y;
    dialog.current.style.transform = `translateY(${Math.max(0, y - drag.current.start)}px)`;
  }, []);
  const finish = useCallback((cancelled = false) => {
    const value = drag.current;
    drag.current = null;
    if (dialog.current) {
      dialog.current.style.transition = "";
      dialog.current.style.transform = "";
    }
    if (!value || cancelled) return;
    const distance = value.y - value.start;
    if (distance > 110 || (distance > 12 && distance / Math.max(1, performance.now() - value.time) > 0.6)) close.current();
  }, []);
  useEffect(() => {
    const element = dialog.current;
    const body = content.current;
    if (!open || !element || !body) return;
    const overflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    element.showModal();
    if (element.animate && !reducedMotion()) {
      entrance.current = element.animate(
        [
          { transform: matchMedia("(max-width: 639px)").matches ? "translateY(100%)" : "translateY(18px)", opacity: 0 },
          { transform: "translateY(0)", opacity: 1 },
        ],
        { duration: 260, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
      );
    }
    const start = (event: TouchEvent) => {
      if (body.scrollTop === 0 && event.touches.length === 1 && !(event.target instanceof Element && event.target.closest("a,button,input,select,textarea")))
        begin(event.touches[0]!.clientY);
    };
    const follow = (event: TouchEvent) => {
      if (!drag.current || event.touches.length !== 1) return;
      const y = event.touches[0]!.clientY;
      if (y <= drag.current.start || body.scrollTop > 0) return finish(true);
      if (y - drag.current.start > 8) {
        event.preventDefault();
        move(y);
      }
    };
    const end = () => finish();
    const cancel = () => finish(true);
    body.addEventListener("touchstart", start, { passive: true });
    body.addEventListener("touchmove", follow, { passive: false });
    body.addEventListener("touchend", end);
    body.addEventListener("touchcancel", cancel);
    return () => {
      body.removeEventListener("touchstart", start);
      body.removeEventListener("touchmove", follow);
      body.removeEventListener("touchend", end);
      body.removeEventListener("touchcancel", cancel);
      finish(true);
      entrance.current?.cancel();
      element.close();
      document.documentElement.style.overflow = overflow;
    };
  }, [open, begin, move, finish]);
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
      className="fixed inset-x-0 bottom-0 top-auto m-0 mx-auto max-h-[88dvh] w-full max-w-[640px] overflow-hidden rounded-t-[var(--radius-sheet)] border border-line bg-surface p-0 text-ink shadow-[var(--shadow-pop)] transition-transform duration-300 ease-[var(--ease-ios)] backdrop:bg-black/35 sm:inset-y-0 sm:my-auto sm:max-w-[520px] sm:rounded-[var(--radius-sheet)] motion-reduce:transition-none"
    >
      <div
        className="touch-none px-4 pb-2 pt-2"
        onPointerDown={(event) => {
          if (!event.isPrimary || event.button !== 0 || (event.target instanceof Element && event.target.closest("button"))) return;
          event.currentTarget.setPointerCapture(event.pointerId);
          begin(event.clientY);
        }}
        onPointerMove={(event) => move(event.clientY)}
        onPointerUp={() => finish()}
        onPointerCancel={() => finish(true)}
      >
        <div aria-hidden="true" className="mx-auto mb-2 h-1 w-9 rounded-full bg-line-strong sm:hidden" />
        <div className="flex items-center justify-between gap-3">
          <h2 id={titleId} className="text-[17px] font-semibold">
            {title}
          </h2>
          <button type="button" aria-label={words.close} onClick={onClose} className="grid size-11 place-items-center rounded-full hover:bg-bg-sunk">
            <Icon name="close" size={20} />
          </button>
        </div>
      </div>
      <div ref={content} className="max-h-[calc(88dvh-76px)] overflow-y-auto overscroll-contain px-4 pb-[calc(16px+env(safe-area-inset-bottom))]">
        {children}
      </div>
    </dialog>
  );
}

/** The phone's bottom bar: save, outline (long pieces), share and the original; hides while reading down. */
export function ReaderToolbar({
  id,
  originalUrl,
  onOutline,
  onShare,
  words,
}: {
  id: string;
  originalUrl: string;
  onOutline?: () => void;
  onShare: () => void;
  words: ItemWords;
}) {
  const [error, setError] = useState<string | null>(null);
  const starred = useIsStarred(id);
  const tool = "press flex flex-col items-center justify-center gap-0.5 rounded-full text-[10.5px] text-ink-3 active:text-accent";
  return (
    <PhoneActionBar label={words.readingTools} error={error} className={`h-[60px] p-1 ${onOutline ? "grid-cols-4" : "grid-cols-3"}`}>
      <button
        type="button"
        aria-label={starred ? words.unsave : words.save}
        aria-pressed={starred}
        className={tool}
        onClick={() => {
          const result = toggleStar({ id });
          setError(result.ok ? null : result.message);
        }}
      >
        <Icon name="bookmark" size={22} filled={starred} />
        <span>{starred ? words.saved : words.save}</span>
      </button>
      {onOutline && (
        <button type="button" onClick={onOutline} className={tool}>
          <Icon name="list" size={22} />
          <span>{words.outline}</span>
        </button>
      )}
      <button type="button" onClick={onShare} className={tool}>
        <Icon name="share" size={22} />
        <span>{words.share}</span>
      </button>
      <a href={originalUrl} target="_blank" rel="noopener noreferrer" className={tool}>
        <Icon name="external" size={22} />
        <span>{words.openOriginal}</span>
      </a>
    </PhoneActionBar>
  );
}

/** The share picture; mounted only after the reader asks for it, and it starts no model work. */
export function SharePoster({ id, title, words }: { id: string; title: string; words: ItemWords }) {
  const [image, setImage] = useState<{ url: string; file: File } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    setImage(null);
    setError(null);
    void fetch(`/og/posters/${encodeURIComponent(id)}.png`, { signal: controller.signal, cache: attempt > 0 ? "reload" : "no-cache" })
      .then(async (response) => {
        if (!response.ok || !response.headers.get("content-type")?.startsWith("image/png")) throw new Error("unavailable");
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setImage({ url: objectUrl, file: new File([blob], `aimine-${id}.png`, { type: "image/png" }) });
      })
      .catch(() => {
        if (!controller.signal.aborted) setError(words.posterFailed);
      });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id, attempt, words]);
  const canShare = image && typeof navigator !== "undefined" && navigator.canShare?.({ files: [image.file] });
  return (
    <div className="space-y-3">
      {image ? (
        <img src={image.url} alt={fill(words.posterAlt, { title })} width={1080} height={1440} className="mx-auto max-h-[55dvh] w-auto max-w-full rounded-lg" />
      ) : (
        <p role="status" className="py-12 text-center text-ink-3">
          {error ?? words.posterPreparing}
        </p>
      )}
      {image && (
        <div className="flex flex-wrap justify-center gap-3">
          <a className="rounded-control border border-line px-4 py-2" href={image.url} download={image.file.name}>
            {words.saveImage}
          </a>
          {canShare && (
            <button
              type="button"
              className="rounded-control border border-line px-4 py-2"
              onClick={async () => {
                setError(null);
                try {
                  await navigator.share({ title, files: [image.file] });
                } catch (cause) {
                  if (!(cause instanceof DOMException && cause.name === "AbortError")) setError(words.shareFailed);
                }
              }}
            >
              {words.shareImage}
            </button>
          )}
        </div>
      )}
      {error && image && (
        <p role="status" className="text-center text-[14px] text-ink-3">
          {error}
        </p>
      )}
      {!image && error && (
        <button type="button" className="mx-auto block rounded-control border border-line px-4 py-2" onClick={() => setAttempt((value) => value + 1)}>
          {words.retry}
        </button>
      )}
      {image && <p className="text-center text-[13px] text-ink-3">{words.longPress}</p>}
    </div>
  );
}

/** Names the face it switches to (宋体 / 黑体), kept in this browser only. */
export function ReadingFaceToggle({ words }: { words: ItemWords }) {
  const serif = useReadingFace() === "serif";
  const label = serif ? words.useSans : words.useSerif;
  return (
    <button
      type="button"
      aria-pressed={serif}
      aria-label={label}
      title={label}
      onClick={() => setReadingFace(serif ? null : "serif")}
      className="inline-flex h-8 shrink-0 items-center rounded-full border border-line-strong bg-surface px-2.5 text-[13px] text-ink-3 transition-colors hover:text-ink"
    >
      <span aria-hidden="true" style={{ fontFamily: serif ? "inherit" : '"Songti SC","STSong","Noto Serif SC",serif' }}>
        {serif ? words.sans : words.serif}
      </span>
    </button>
  );
}
