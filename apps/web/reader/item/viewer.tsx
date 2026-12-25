// A picture of an article, or of a post, seen large: it comes up out of its place on the page and goes back into it. It
// follows the finger, sideways to the next and down to put it away, and goes on with the speed the finger gave it.
import { type PointerEvent, type Ref, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EASE, still, TIME } from "../lib/motion.ts";
import { usePresence } from "../parts/motion.tsx";
import { useModal } from "../parts/sheet.tsx";
import { Icon } from "../shell/icons.tsx";
import type { CardWords } from "./card-words.ts";

/** `at` is the picture on the page, `src` the same one as large as there is, `small` the file the page shows. */
export type Picture = { at: HTMLImageElement; src: string; small: string; alt: string };

/** The dark between two pictures. */
const GAP = 24;
/** A finger has chosen its way after so many pixels, and let go it would carry the picture on for so long. */
const TURN = 8;
const SLIDE = 300;
const placeOf = (index: number, by = 0) => `translateX(calc(${-index} * (100% + ${GAP}px) + ${by}px))`;
const matrix = (el: Element) => new DOMMatrixReadOnly(getComputedStyle(el).transform);

type Look = { transform: string; opacity: number };
const SHOWN: Look = { transform: "none", opacity: 1 };
/** Moves `el` to a look, from the one it has at this moment or from `start`. */
function move(el: HTMLElement, to: Partial<Look>, duration: number, start?: Partial<Look>): Animation {
  const { transform, opacity } = getComputedStyle(el);
  for (const running of el.getAnimations()) running.cancel();
  const end = { ...SHOWN, ...to };
  el.style.transform = end.transform;
  el.style.opacity = String(end.opacity);
  return el.animate([start ? { ...SHOWN, ...start } : { transform, opacity }, end], { duration: still() ? 0 : duration, easing: EASE });
}

const WHOLE = "inset(0px)";
/** Lays `frame`, which stands in the middle of the screen, over the picture on the page; null where that is not in sight. */
function overThumb(at: HTMLImageElement, frame: HTMLElement): { transform: string; clip: string | null } | null {
  const seen = at.getBoundingClientRect();
  if (!at.isConnected || !seen.width || seen.bottom < 0 || seen.top > window.innerHeight) return null;
  // The page may show only the middle of it.
  const scale = Math.max(seen.width / frame.offsetWidth, seen.height / frame.offsetHeight);
  const screen = frame.closest("dialog")!;
  const x = seen.left + seen.width / 2 - screen.clientWidth / 2,
    y = seen.top + seen.height / 2 - screen.clientHeight / 2;
  const [across, down] = [(frame.offsetWidth - seen.width / scale) / 2, (frame.offsetHeight - seen.height / scale) / 2];
  return { transform: `translate(${x}px, ${y}px) scale(${scale})`, clip: across + down > 2 ? `inset(${down}px ${across}px)` : null };
}

/** One picture in the middle of the screen: the page's own at once, the large one in its stead as soon as it is there. */
function Slide({ picture, index, here, frame, words }: { picture: Picture; index: number; here: boolean; frame: Ref<HTMLDivElement>; words: CardWords }) {
  const { at, src, small, alt } = picture;
  const [size, setSize] = useState(() => ({ width: at.naturalWidth || at.width || 3, height: at.naturalHeight || at.height || 2 }));
  const [failed, setFailed] = useState(false);
  const [large, setLarge] = useState<"no" | "asked" | "there" | "failed">("no");
  // Only what is looked at is fetched large.
  if (here && large === "no" && src !== small) setLarge("asked");
  const ratio = size.width / size.height;
  return (
    <div className="absolute inset-y-0 grid w-full place-items-center" style={{ left: `calc(${index} * (100% + ${GAP}px))` }}>
      <div
        ref={frame}
        className="relative overflow-hidden rounded-tile bg-bg-sunk"
        style={{
          aspectRatio: ratio,
          width: `min(94vw, ${84 * ratio}vh${src === small && at.naturalWidth ? `, ${Math.max(at.naturalWidth, at.width)}px` : ""})`,
        }}
      >
        {large !== "there" && !failed && (
          <img
            src={small}
            alt={alt}
            decoding="sync"
            draggable={false}
            className="size-full object-contain"
            onLoad={({ currentTarget: { naturalWidth: width, naturalHeight: height } }) => setSize({ width, height })}
            onError={() => setFailed(true)}
          />
        )}
        {failed && large !== "there" && <p className="absolute inset-0 grid place-items-center text-[15px] text-ink-3">{words.pictureFailed}</p>}
        {(large === "asked" || large === "there") && (
          <img
            src={src}
            alt={large === "there" ? alt : ""}
            draggable={false}
            className={`absolute inset-0 size-full object-contain ${large === "there" ? "" : "opacity-0"}`}
            // Shown only once it can be painted whole.
            onLoad={({ currentTarget: image }) => {
              const there = () => setLarge("there");
              void image.decode().then(there, there);
            }}
            onError={() => setLarge("failed")}
          />
        )}
      </div>
    </div>
  );
}

/** `index`: which of the `pictures`, null once it is put away. */
export function Viewer({
  pictures,
  index,
  onIndex,
  onClose,
  words,
}: {
  pictures: Picture[];
  index: number | null;
  onIndex: (index: number) => void;
  onClose: () => void;
  words: CardWords;
}) {
  const open = index !== null;
  const last = useRef(0);
  if (open) last.current = index;
  const at = last.current;
  const several = pictures.length > 1;
  const strip = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  const shade = useRef<HTMLDivElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  /** The picture on the page that is seen large just now; its place there is empty meanwhile. */
  const away = useRef<HTMLImageElement | null>(null);
  /** The finger: where it was put down, which way it went, how far things then were, and where it has been this last moment. */
  const hand = useRef<{
    x: number;
    y: number;
    way: "x" | "y" | null;
    from: { x: number; y: number };
    trail: Array<{ x: number; y: number; time: number }>;
  } | null>(null);
  const take = (picture: HTMLImageElement | null) => {
    if (away.current !== picture) away.current?.style.removeProperty("opacity");
    away.current = picture;
    if (picture) picture.style.opacity = "0";
  };
  const dim = (opacity: number, duration: number, start?: Look) => {
    for (const el of [shade.current!, tools.current!]) move(el, { opacity }, duration, start);
  };
  const dialog = useModal(
    open,
    (coming) => {
      const el = frame.current!;
      const from = overThumb(pictures[at]!.at, el);
      hand.current = null;
      if (coming) {
        // Taken back on its way out, it goes on from where it is.
        const under = el.getAnimations().length > 0;
        dim(1, TIME.sheet, under ? undefined : { ...SHOWN, opacity: 0 });
        const arriving = move(el, SHOWN, TIME.sheet, under ? undefined : from ? { transform: from.transform } : { transform: "scale(0.96)", opacity: 0 });
        if (!under && from?.clip) el.animate({ clipPath: [from.clip, WHOLE] }, { duration: still() ? 0 : TIME.sheet, easing: EASE });
        return arriving;
      }
      dim(0, TIME.move);
      const leaving = move(el, from ? { transform: from.transform } : { transform: getComputedStyle(el).transform, opacity: 0 }, TIME.move);
      if (from?.clip) el.animate({ clipPath: [WHOLE, from.clip] }, { duration: still() ? 0 : TIME.move, easing: EASE, fill: "forwards" });
      leaving.finished.then(
        () => take(null),
        () => {},
      );
      return leaving;
    },
    onClose,
  );
  const { mounted } = usePresence<HTMLDivElement>(open, TIME.move + 60);
  // biome-ignore lint/correctness/useExhaustiveDependencies: when another picture is looked at.
  useLayoutEffect(() => {
    if (open) take(pictures[at]!.at);
  }, [open, at, pictures]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on the way out.
  useEffect(() => () => take(null), []);

  /** How long the next picture takes to come: less when the finger threw it. */
  const pace = useRef<number>(TIME.move);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `mounted` puts the row in place as it is drawn anew.
  useLayoutEffect(() => {
    const row = strip.current;
    if (!row) return;
    if (row.style.transform) move(row, { transform: placeOf(at) }, pace.current);
    else row.style.transform = placeOf(at);
    pace.current = TIME.move;
  }, [at, mounted]);
  const step = (by: number) => pictures[at + by] && onIndex(at + by);

  // The finger. While the reader has made the picture larger with two, one moves it about instead.
  const [enlarged, setEnlarged] = useState(false);
  useEffect(() => {
    const view = window.visualViewport;
    if (!open || !view) return;
    const look = () => setEnlarged(view.scale > 1.01);
    look();
    view.addEventListener("resize", look);
    return () => view.removeEventListener("resize", look);
  }, [open]);
  /** Whether what the finger has just done was more than a tap. */
  const moved = useRef(false);
  const width = () => window.innerWidth + GAP;
  const down = ({ pointerType, isPrimary, clientX: x, clientY: y, timeStamp: time }: PointerEvent) => {
    moved.current = false;
    if (!isPrimary && hand.current) {
      // Two fingers: they mean to make it larger.
      hand.current = null;
      settle();
    }
    if (pointerType === "mouse" || !isPrimary || enlarged || !open) return;
    const [row, picture] = [strip.current!, frame.current!];
    // What is still moving stays where it is caught.
    const caught = [row, picture].some((el) => el.getAnimations().length > 0);
    const aside = matrix(row).m41 + at * width();
    const { m41, m42 } = matrix(picture);
    hand.current = { x, y, way: null, from: { x: 0, y: 0 }, trail: [{ x, y, time }] };
    if (!caught) return;
    if (Math.abs(aside) > 1) {
      moved.current = true;
      move(row, { transform: placeOf(at, aside) }, 0);
      Object.assign(hand.current, { way: "x", from: { x: aside, y: 0 } });
    } else if (m41 || m42) {
      move(picture, { transform: getComputedStyle(picture).transform }, 0);
      Object.assign(hand.current, { way: "y", from: { x: m41, y: m42 } });
    }
  };
  const follow = ({ isPrimary, clientX: x, clientY: y, timeStamp: time }: PointerEvent) => {
    const held = hand.current;
    if (!held || !isPrimary) return;
    const [dx, dy] = [Math.abs(x - held.x), y - held.y];
    if (Math.max(dx, Math.abs(dy)) >= TURN) moved.current = true;
    if (!held.way) {
      if (!moved.current) return;
      if (dx > Math.abs(dy) ? !several : dy < 0) {
        hand.current = null;
        return settle();
      }
      Object.assign(held, { way: dx > Math.abs(dy) ? "x" : "y", x, y, trail: [] });
    }
    held.trail = [...held.trail.filter((past) => time - past.time < 100), { x, y, time }];
    if (held.way === "x") {
      const by = held.from.x + x - held.x;
      // Past the first and the last it gives way only unwillingly.
      strip.current!.style.transform = placeOf(at, pictures[at - Math.sign(by)] ? by : by / 3);
      return;
    }
    const by = Math.max(Math.min(0, held.from.y), held.from.y + y - held.y);
    const far = Math.min(1, by / (window.innerHeight * 0.6));
    frame.current!.style.transform = `translate(${held.from.x + x - held.x}px, ${by}px) scale(${1 - 0.15 * Math.max(0, far)})`;
    for (const el of [shade.current!, tools.current!]) {
      for (const running of el.getAnimations()) running.cancel();
      el.style.opacity = String(1 - far);
    }
  };
  /** Back to where it stands when nobody touches it. */
  const settle = () => {
    move(strip.current!, { transform: placeOf(at) }, TIME.move);
    move(frame.current!, SHOWN, TIME.move);
    dim(1, TIME.move);
  };
  const up = ({ isPrimary, timeStamp: time }: PointerEvent, cancelled = false) => {
    const held = hand.current;
    if (!held || !isPrimary) return;
    hand.current = null;
    if (!moved.current) {
      // It was caught on its way: it goes on, and a tap, whose click comes next, closes it from there.
      if (held.way) settle();
      return;
    }
    const [first, end] = [held.trail[0], held.trail.at(-1)];
    const spent = first && end ? end.time - first.time : 0;
    // A finger that came to rest before it let go has no speed left.
    const speed = (way: "x" | "y") => (spent < 4 || time - end!.time > 60 ? 0 : (end![way] - first![way]) / spent);
    if (cancelled || !held.way || !end) return settle();
    if (held.way === "y") return held.from.y + end.y - held.y + speed("y") * SLIDE > window.innerHeight / 4 ? onClose() : settle();
    const by = held.from.x + end.x - held.x + speed("x") * SLIDE;
    const next = Math.abs(by) > width() / 2 ? -Math.sign(by) : 0;
    if (!next || !pictures[at + next]) return settle();
    const left = width() - Math.abs(held.from.x + end.x - held.x);
    // The site's curve starts out at about twice its mean speed; so the row goes on as fast as the finger moved it.
    pace.current = Math.max(TIME.quick, Math.min(TIME.sheet, (2.25 * left) / Math.max(Math.abs(speed("x")), 0.1)));
    onIndex(at + next);
  };

  const arrow = "press absolute inset-y-0 my-auto grid size-11 place-items-center rounded-full bg-black/50 aria-disabled:opacity-30 pointer-coarse:sr-only";
  return createPortal(
    <dialog
      ref={dialog}
      aria-label={words.articleImage}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // A browser may close it whatever the page says, on a second Escape.
      onClose={() => open && !dialog.current?.open && onClose()}
      onKeyDown={(event) => {
        if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
        event.preventDefault();
        step(event.key === "ArrowRight" ? 1 : -1);
      }}
      onPointerDown={down}
      onPointerMove={follow}
      onPointerUp={up}
      onPointerCancel={(event) => up(event, true)}
      onClick={(event) => !moved.current && !(event.target as Element).closest("button") && onClose()}
      className={`fixed inset-0 z-[70] m-0 h-dvh max-h-none w-full max-w-none cursor-zoom-out select-none overflow-hidden border-0 bg-transparent p-0 text-white backdrop:bg-transparent ${enlarged ? "" : "touch-pinch-zoom"}`}
    >
      {mounted && (
        <>
          <div ref={shade} aria-hidden="true" className="absolute inset-0 bg-black/90" />
          <div ref={strip} className="absolute inset-0">
            {pictures.map(
              (picture, i) =>
                Math.abs(i - at) <= 1 && (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the same picture may stand on the page twice.
                  <Slide key={i} picture={picture} index={i} here={i === at} frame={i === at ? frame : null} words={words} />
                ),
            )}
          </div>
          <div ref={tools} className="pointer-events-none absolute inset-0 *:pointer-events-auto">
            <button
              type="button"
              aria-label={words.closeImage}
              onClick={onClose}
              className="press absolute right-3 top-[max(12px,env(safe-area-inset-top))] grid size-11 place-items-center rounded-full bg-black/50"
            >
              <Icon name="close" size={20} />
            </button>
            {several && (
              <>
                <button type="button" aria-label={words.previous} aria-disabled={!at} onClick={() => step(-1)} className={`${arrow} left-3`}>
                  <Icon name="arrowLeft" size={20} />
                </button>
                <button type="button" aria-label={words.next} aria-disabled={at === pictures.length - 1} onClick={() => step(1)} className={`${arrow} right-3`}>
                  <Icon name="arrowRight" size={20} />
                </button>
                <span
                  aria-live="polite"
                  className="num absolute inset-x-0 bottom-[max(20px,env(safe-area-inset-bottom))] mx-auto w-fit rounded-full bg-black/50 px-3 py-1 text-[15px]"
                >
                  {at + 1} / {pictures.length}
                </span>
              </>
            )}
          </div>
        </>
      )}
    </dialog>,
    document.body,
  );
}
