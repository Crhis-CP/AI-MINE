// What lies over the page and has to be dealt with first: a native modal (focus and Escape), shaped as a sheet on phones
// and as a small window on wide screens (TASK-0903). It comes up from the foot of the screen, follows the finger, and
// leaves with the speed the finger gave it; the page behind can be used again the moment it starts to go.
import { type ReactNode, type RefObject, useCallback, useId, useLayoutEffect, useRef } from "react";
import { useLocation } from "react-router";
import { localeOf, wordsFor } from "../i18n/locale.ts";
import { addLayer } from "../lib/layers.ts";
import { EASE, holdPage, still, TIME } from "../lib/motion.ts";
import { Icon } from "../shell/icons.tsx";
import { Settle, usePresence } from "./motion.tsx";

const ON_PHONE = "(max-width: 640px)";
const SHOWN = { transform: "none", opacity: 1 };
const CLEAR = { opacity: 0 };
/** How a movement on the site's curve starts out, so that one taken over from a finger goes on at the finger's speed. */
const FIRST_STEP = 2.25;
/** It leaves sooner than it came: the reader has decided. */
const LEAVE = 240;
/** Let go, it would slide on for this long; past the middle it goes. */
const SLIDE = 300;

/** Moves `el` to a look: from the one it has at this moment when it is on its way or in a hand, or else from `start`. */
function moveTo(el: HTMLElement, to: Keyframe, start: Keyframe, duration: number, easing = EASE): Animation {
  // Where it has got to is asked only when it is under way: asking makes the whole page be laid out there and then.
  const under = el.getAnimations().length > 0 || el.style.transform || el.style.opacity;
  const { transform, opacity } = under ? getComputedStyle(el) : { transform: "", opacity: "" };
  const from = under ? { transform, opacity } : start;
  for (const running of el.getAnimations()) running.cancel();
  el.style.transform = "";
  el.style.opacity = "";
  return el.animate([from, to], { duration: still() ? 0 : duration, easing, fill: to === SHOWN ? "backwards" : "forwards" });
}

/**
 * A native modal that has a way in and a way out. `play` moves it: in (true) or out; what it returns for the way out is
 * waited for. While it leaves it is no longer modal, so nothing on the page waits for it. Back calls `close`.
 */
export function useModal(open: boolean, play: (coming: boolean) => Animation, close: () => void): RefObject<HTMLDialogElement | null> {
  const dialog = useRef<HTMLDialogElement>(null);
  const act = useRef({ play, close });
  act.current = { play, close };
  useLayoutEffect(() => {
    const el = dialog.current;
    if (!open || !el) return;
    // It may still be on its way out.
    el.removeAttribute("open");
    el.inert = false;
    // First, so that the page is laid out once for both.
    const letGo = holdPage();
    el.showModal();
    const gone = addLayer(() => act.current.close());
    act.current.play(true);
    return () => {
      letGo();
      gone();
      el.close();
      el.inert = true;
      el.setAttribute("open", "");
      const over = () => {
        if (el.inert) el.removeAttribute("open");
      };
      act.current.play(false).finished.then(over, () => {});
    };
  }, [open]);
  return dialog;
}

/** `view` tells one content of the same sheet from another: its height goes over to the new one. */
export function Sheet({
  open,
  onClose,
  title,
  view = "",
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  view?: string;
  children: ReactNode;
}) {
  const words = wordsFor(localeOf(useLocation().pathname));
  const titleId = useId();
  const panel = useRef<HTMLDivElement>(null);
  const shade = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  /** The finger on it: where it was put down, how far down the sheet then stood, and where it has been this last moment. */
  const drag = useRef<{ from: number; at: number; trail: Array<{ y: number; time: number }> } | null>(null);
  const thrown = useRef(0);
  /** Whether the press began beside the sheet; one that began in it and slipped off closes nothing. */
  const beside = useRef(false);
  const dialog = useModal(
    open,
    (coming) => {
      const phone = matchMedia(ON_PHONE).matches;
      const el = panel.current!;
      const hidden = phone ? { transform: "translateY(100%)", opacity: 1 } : { transform: "scale(0.96)", opacity: 0 };
      drag.current = null;
      const speed = thrown.current;
      thrown.current = 0;
      const left = () => el.offsetHeight - new DOMMatrixReadOnly(getComputedStyle(el).transform).m42;
      const leave = speed > 0 ? Math.max(120, Math.min(LEAVE, (FIRST_STEP * left()) / speed)) : LEAVE;
      const time = coming ? (phone ? TIME.sheet : TIME.move) : leave;
      if (coming) moveTo(shade.current!, SHOWN, CLEAR, time);
      else moveTo(shade.current!, CLEAR, SHOWN, time);
      return coming ? moveTo(el, SHOWN, hidden, time) : moveTo(el, hidden, SHOWN, time);
    },
    onClose,
  );
  // What it showed last stays in it until it has gone.
  const { mounted } = usePresence<HTMLDivElement>(open, LEAVE);
  const last = useRef({ title, view, children });
  if (open) last.current = { title, view, children };
  const shown = last.current;

  const begin = useCallback((y: number, time: number) => {
    if (!matchMedia(ON_PHONE).matches || !panel.current || !shade.current) return;
    const at = new DOMMatrixReadOnly(getComputedStyle(panel.current).transform).m42;
    for (const el of [panel.current, shade.current]) for (const running of el.getAnimations()) running.cancel();
    drag.current = { from: y, at, trail: [{ y, time }] };
    if (at) panel.current.style.transform = `translateY(${at}px)`;
  }, []);
  const move = useCallback((y: number, time: number) => {
    const hand = drag.current;
    if (!hand || !panel.current || !shade.current) return;
    hand.trail = [...hand.trail.filter((past) => time - past.time < 100), { y, time }];
    const down = Math.max(0, hand.at + y - hand.from);
    panel.current.style.transform = `translateY(${down}px)`;
    shade.current.style.opacity = String(1 - down / panel.current.offsetHeight);
  }, []);
  const finish = useCallback((time: number, cancelled = false) => {
    const hand = drag.current;
    drag.current = null;
    if (!hand || !panel.current || !shade.current) return;
    const first = hand.trail[0]!,
      last = hand.trail.at(-1)!;
    const down = Math.max(0, hand.at + last.y - hand.from);
    // A finger that came to rest before it let go has no speed left.
    const speed = time - last.time > 60 || last.time - first.time < 4 ? 0 : (last.y - first.y) / (last.time - first.time);
    if (!cancelled && down + speed * SLIDE > panel.current.offsetHeight / 2) {
      thrown.current = Math.max(speed, 0);
      close.current();
      return;
    }
    moveTo(panel.current, SHOWN, SHOWN, TIME.move);
    moveTo(shade.current, SHOWN, SHOWN, TIME.move);
  }, []);
  // From its content the sheet is drawn down only once that is at its top.
  useLayoutEffect(() => {
    const body = content.current;
    if (!mounted || !body) return;
    let start: number | null = null;
    const down = (event: TouchEvent) => {
      const target = event.target;
      const taken = target instanceof Element && target.closest("input,select,textarea");
      start = body.scrollTop <= 0 && event.touches.length === 1 && !taken ? event.touches[0]!.clientY : null;
    };
    const follow = (event: TouchEvent) => {
      if (event.touches.length !== 1) return;
      const y = event.touches[0]!.clientY;
      if (!drag.current) {
        if (start === null || body.scrollTop > 0 || y < start) start = null;
        if (start === null || y - start <= 8) return;
        begin(y, event.timeStamp);
        if (!drag.current) return;
      }
      if (event.cancelable) event.preventDefault();
      move(y, event.timeStamp);
    };
    const end = (event: TouchEvent) => finish(event.timeStamp);
    const cancel = (event: TouchEvent) => finish(event.timeStamp, true);
    body.addEventListener("touchstart", down, { passive: true });
    body.addEventListener("touchmove", follow, { passive: false });
    body.addEventListener("touchend", end);
    body.addEventListener("touchcancel", cancel);
    return () => {
      body.removeEventListener("touchstart", down);
      body.removeEventListener("touchmove", follow);
      body.removeEventListener("touchend", end);
      body.removeEventListener("touchcancel", cancel);
    };
  }, [mounted, begin, move, finish]);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes it too (onCancel).
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // A browser may close it whatever the page says, on a second Escape.
      onClose={() => open && !dialog.current?.open && onClose()}
      onPointerDown={(event) => {
        beside.current = event.target === event.currentTarget;
      }}
      onClick={(event) => beside.current && event.target === event.currentTarget && onClose()}
      className="fixed inset-0 z-[70] m-0 h-dvh max-h-none w-full max-w-none overflow-clip border-0 bg-transparent p-0 text-ink backdrop:bg-transparent open:flex open:items-end open:justify-center sm:open:items-center"
    >
      <div ref={shade} aria-hidden="true" className="pointer-events-none absolute inset-0 bg-black/35" />
      <div
        ref={panel}
        className="relative flex max-h-[88dvh] w-full max-w-[640px] flex-col overflow-hidden rounded-t-[var(--radius-sheet)] bg-surface shadow-[var(--shadow-pop)] sm:max-w-[520px] sm:rounded-[var(--radius-sheet)]"
      >
        <div
          className="shrink-0 touch-none px-4 pb-2 pt-2"
          onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0 || (event.target instanceof Element && event.target.closest("button"))) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            begin(event.clientY, event.timeStamp);
          }}
          onPointerMove={(event) => move(event.clientY, event.timeStamp)}
          onPointerUp={(event) => finish(event.timeStamp)}
          onPointerCancel={(event) => finish(event.timeStamp, true)}
        >
          <div aria-hidden="true" className="mx-auto mb-2 h-1 w-9 rounded-full bg-line-strong sm:hidden" />
          <div className="flex items-center justify-between gap-3">
            <h2 id={titleId} className="text-[17px] font-semibold">
              {shown.title}
            </h2>
            <button
              type="button"
              aria-label={words.close}
              onClick={onClose}
              className="press -mr-2 grid size-11 place-items-center rounded-full hover:bg-bg-sunk"
            >
              <Icon name="close" size={20} />
            </button>
          </div>
        </div>
        <div ref={content} className="min-h-0 overflow-y-auto overscroll-contain px-4 pb-[calc(16px+env(safe-area-inset-bottom))]">
          {mounted && (
            <Settle id={shown.view}>
              <div key={shown.view} className={shown.view ? "fade-in" : undefined}>
                {shown.children}
              </div>
            </Settle>
          )}
        </div>
      </div>
    </dialog>
  );
}
