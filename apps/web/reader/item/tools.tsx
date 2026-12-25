// The reading page's tools (TASK-0903): sharing and the share picture, the phone's top row and reading toolbar, and the
// 宋体 switch. An event and a law share the top row.
import { type ReactNode, useEffect, useState } from "react";
import { useLocation } from "react-router";
import { setReadingFace, useReadingFace } from "../../app/lib/local-state.ts";
import { fill, type Locale, localeOf, wordsFor } from "../i18n/locale.ts";
import { keepWords, useKeep } from "../parts/keep.tsx";
import { Knob } from "../parts/list.tsx";
import { Bookmark, Swap } from "../parts/motion.tsx";
import { PhoneActionBar } from "../parts/phone-actions.tsx";
import { SHEET_ROW, ShareButton, type Shared } from "../parts/share.tsx";
import { Icon } from "../shell/icons.tsx";
import { ThemeToggle } from "../shell/ThemeToggle.tsx";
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

/** The phone's bottom bar: save, outline (long pieces), share and the original; hides while reading down. */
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
  const tool = "press flex flex-col items-center justify-center gap-0.5 rounded-full text-[11px] text-ink-3";
  return (
    <PhoneActionBar label={words.readingTools} className={`h-[60px] p-1 ${onOutline ? "grid-cols-4" : "grid-cols-3"}`}>
      <button type="button" aria-label={on ? unsave : save} aria-pressed={on} className={tool} onClick={press}>
        <Bookmark on={on} size={22} />
        <Swap id={on ? 1 : 0}>{on ? saved : save}</Swap>
      </button>
      {onOutline && (
        <button type="button" onClick={onOutline} className={tool}>
          <Icon name="list" size={22} />
          <span>{words.outline}</span>
        </button>
      )}
      <ShareButton {...shared} className={tool}>
        {(label) => (
          <>
            <Icon name="share" size={22} />
            <span>{label}</span>
          </>
        )}
      </ShareButton>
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

/** The same choice as a row of a phone's sheet. */
export function ReadingFaceRow({ words }: { words: ItemWords }) {
  const serif = useReadingFace() === "serif";
  return (
    <button type="button" role="switch" aria-checked={serif} onClick={() => setReadingFace(serif ? null : "serif")} className={SHEET_ROW}>
      <span
        aria-hidden="true"
        className="grid w-5 place-items-center text-[17px] text-ink-3"
        style={{ fontFamily: '"Songti SC","STSong","Noto Serif SC",serif' }}
      >
        {words.serif.slice(0, 1)}
      </span>
      <span className="flex-1">{words.useSerif}</span>
      <Knob on={serif} />
    </button>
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
      className="inline-flex h-8 shrink-0 items-center rounded-full border border-line-strong bg-surface px-2.5 text-[13px] text-ink-3 hover:text-ink"
    >
      <span aria-hidden="true" style={{ fontFamily: serif ? "inherit" : '"Songti SC","STSong","Noto Serif SC",serif' }}>
        {serif ? words.sans : words.serif}
      </span>
    </button>
  );
}
