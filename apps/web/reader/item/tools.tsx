// The reading page's tools (TASK-0903): the phone's top row and reading toolbar, the share picture and the 宋体 switch.
// An event and a law share the top row.
import { type ReactNode, useEffect, useState } from "react";
import { flushSync } from "react-dom";
import { useLocation } from "react-router";
import { setReadingFace, useReadingFace } from "../../app/lib/local-state.ts";
import { fill, type Locale, localeOf, wordsFor } from "../i18n/locale.ts";
import { still, TIME } from "../lib/motion.ts";
import { TEXT_BUTTON } from "../parts/buttons.ts";
import { keepWords, useKeep } from "../parts/keep.tsx";
import { Knob } from "../parts/switch.tsx";
import { Bookmark, Swap } from "../parts/motion.tsx";
import { ACTION, PhoneActionBar } from "../parts/phone-actions.tsx";
import { SHEET_ROW, ShareButton, type Shared, shareWords } from "../parts/share.tsx";
import { useToast } from "../parts/toast.tsx";
import { Icon } from "../shell/icons.tsx";
import { useRetrying } from "../shell/Offline.tsx";
import { ThemeToggle } from "../shell/ThemeToggle.tsx";
import { holdReading } from "./place.ts";
import type { ItemWords } from "./words.ts";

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
      <button type="button" aria-label={moreLabel} onClick={onMore} className="press -mr-1 grid size-11 place-items-center rounded-full text-ink-3">
        <Icon name="more" size={22} />
      </button>
    </div>
  );
}

/**
 * The phone's bottom bar: save, outline, share and the original; it hides while reading down. The outline has its place
 * from the start, so nothing moves under a finger when the text comes; it gives it up only where a text has none.
 */
export function ReaderToolbar({
  id,
  originalUrl,
  onOutline,
  pending,
  words,
  ...shared
}: Shared & { id: string; originalUrl: string; onOutline?: () => void; pending: boolean; words: ItemWords }) {
  const locale = localeOf(useLocation().pathname);
  const [on, press] = useKeep({ type: "item", id });
  const { save, saved, unsave } = keepWords(locale);
  const tool = "press flex min-w-0 flex-col items-center justify-center gap-0.5 overflow-hidden rounded-full text-[11px] text-ink-3";
  const place = onOutline || pending;
  return (
    <PhoneActionBar
      label={words.readingTools}
      className={`h-[60px] p-1 transition-[grid-template-columns] duration-[var(--move)] ease-[var(--ease-ios)] ${place ? "grid-cols-[1fr_1fr_1fr_1fr]" : "grid-cols-[1fr_0fr_1fr_1fr]"}`}
    >
      <button type="button" aria-label={on ? unsave : save} aria-pressed={on} className={tool} onClick={press}>
        <Bookmark on={on} size={22} />
        <Swap id={on ? 1 : 0}>{on ? saved : save}</Swap>
      </button>
      <button type="button" disabled={!onOutline} onClick={onOutline} className={`${tool} disabled:opacity-40 ${place ? "" : "invisible"}`}>
        <Icon name="list" size={22} />
        <span>{words.outline}</span>
      </button>
      <ShareButton {...shared} className={tool}>
        {(label) => (
          <>
            <Icon name="share" size={22} />
            <span>{label}</span>
          </>
        )}
      </ShareButton>
      <a href={originalUrl} target="_blank" rel="noopener noreferrer" aria-label={words.openOriginal} className={tool}>
        <Icon name="external" size={22} />
        <span>{words.openOriginalShort}</span>
      </a>
    </PhoneActionBar>
  );
}

/** The share picture, asked for only once the reader wants it; its place is there from the start, so nothing moves when it comes. */
export function SharePoster({ id, title, words }: { id: string; title: string; words: ItemWords }) {
  const { shareImage } = shareWords(localeOf(useLocation().pathname));
  const [image, setImage] = useState<{ url: string; file: File } | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [foot, say] = useToast();
  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    fetch(`/og/posters/${encodeURIComponent(id)}.png`, { signal: controller.signal, cache: attempt > 0 ? "reload" : "no-cache" })
      .then(async (response) => {
        if (!response.ok || !response.headers.get("content-type")?.startsWith("image/png")) throw new Error("unavailable");
        const blob = await response.blob();
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setImage({ url, file: new File([blob], `aimine-${id}.png`, { type: "image/png" }) });
        setFailed(false);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, attempt]);
  const again = () => setAttempt((n) => n + 1);
  useRetrying(failed, again);
  // Whether the device passes pictures on is known before this one is there.
  const [passes] = useState(() => !!navigator.canShare?.({ files: [new File([""], "x.png", { type: "image/png" })] }));
  const pass = async () => {
    try {
      await navigator.share({ title, files: [image!.file] });
    } catch (cause) {
      if (!(cause instanceof DOMException && cause.name === "AbortError")) say(words.shareFailed, { alert: true });
    }
  };
  return (
    <div className="flex flex-col items-center gap-4">
      <div
        role="status"
        className="relative grid aspect-3/4 w-[min(100%,41vh)] place-items-center overflow-hidden rounded-tile bg-bg-sunk text-[15px] text-ink-3"
      >
        {image ? (
          <img src={image.url} alt={fill(words.posterAlt, { title })} width={1080} height={1440} className="fade-in size-full" />
        ) : failed ? (
          <p className="text-center">
            {words.pictureFailed}
            <br />
            <button
              type="button"
              onClick={() => {
                setFailed(false);
                again();
              }}
              className={TEXT_BUTTON}
            >
              {words.retry}
            </button>
          </p>
        ) : (
          <>
            <div aria-hidden="true" className="skeleton absolute inset-0" />
            <span className="sr-only">{words.posterPreparing}</span>
          </>
        )}
      </div>
      <div className={`flex flex-wrap justify-center gap-3 waiting ${image ? "" : "pointer-events-none"}`} data-waiting={!image}>
        <a className={`${ACTION} bg-accent text-accent-contrast`} href={image?.url} download={image?.file.name}>
          {words.saveImage}
        </a>
        {passes && (
          <button type="button" disabled={!image} className={`${ACTION} bg-bg-sunk text-ink`} onClick={() => void pass()}>
            {shareImage}
          </button>
        )}
      </div>
      <p className="hidden text-center text-[13px] leading-[18px] text-ink-3 pointer-coarse:block">{words.longPress}</p>
      {foot}
    </div>
  );
}

const SERIF = { fontFamily: '"Songti SC","STSong","Noto Serif SC",serif' };
/** 宋体 for every long read in this browser, or not. The line being read stays where it is on the screen. */
function useSerif(): [on: boolean, turn: () => void] {
  const on = useReadingFace() === "serif";
  const turn = () => {
    const back = holdReading(":scope > *");
    flushSync(() => setReadingFace(on ? null : "serif"));
    back();
    if (still()) return;
    for (const text of document.querySelectorAll(".prose, .reading-serif"))
      text.animate([{ opacity: 0.2 }, { opacity: 1 }], { duration: TIME.move, easing: "ease" });
  };
  return [on, turn];
}

/** As a row of a phone's sheet. */
export function ReadingFaceRow({ words }: { words: ItemWords }) {
  const [on, turn] = useSerif();
  return (
    <button type="button" role="switch" aria-checked={on} onClick={turn} className={SHEET_ROW}>
      <span aria-hidden="true" className="grid w-5 place-items-center text-[17px] text-ink-3" style={SERIF}>
        {words.serifMark}
      </span>
      <span className="flex-1">{words.serif}</span>
      <Knob on={on} />
    </button>
  );
}

/** As a round button in the row of them on a wide screen. */
export function ReadingFaceToggle({ words }: { words: ItemWords }) {
  const [on, turn] = useSerif();
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={words.serif}
      title={words.serif}
      onClick={turn}
      className={`press hit grid size-9 shrink-0 place-items-center rounded-full text-[17px] ${on ? "bg-accent-soft text-accent" : "text-ink-4 hover:bg-bg-sunk hover:text-ink-2"}`}
    >
      <span aria-hidden="true" style={SERIF}>
        {words.serifMark}
      </span>
    </button>
  );
}
