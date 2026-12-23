// Where what is saved lives, how much of it there is, and the way to take it to another device (TASK-0944, TASK-1043):
// one file out, one file in. A card at the foot of the page on a phone; behind the “备份” button on a wide screen.
import { useEffect, useId, useRef, useState } from "react";
import { exportBundle, IMPORT_MAX_CHARS, importBundle } from "../../app/lib/backup.ts";
import { STARRED_LIMIT } from "../../app/lib/local-state.ts";
import { scrollBehavior } from "../../app/lib/motion.ts";
import { fill, type Locale } from "../i18n/locale.ts";
import { Icon } from "../shell/icons.tsx";
import { backupName, ringOffset } from "./list.ts";
import { savedWords, storeMessage } from "./words.ts";

const R = 26;
const ROUND = 2 * Math.PI * R;

/** How much of this device's room for saves is used. It draws itself once the saved list has been read. */
function Ring({ count, drawn }: { count: number; drawn: boolean }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 64 64" fill="none" className="size-11 flex-none lg:size-16">
      <circle cx="32" cy="32" r={R} stroke="var(--bg-sunk)" strokeWidth="6" />
      <circle
        cx="32"
        cy="32"
        r={R}
        stroke="var(--gold)"
        strokeWidth="6"
        strokeLinecap="round"
        strokeDasharray={ROUND.toFixed(1)}
        strokeDashoffset={(drawn ? ringOffset(count, STARRED_LIMIT, ROUND) : ROUND).toFixed(1)}
        transform="rotate(-90 32 32)"
        className="transition-[stroke-dashoffset] duration-1000 ease-[var(--ease-ios)]"
        opacity={count > 0 && drawn ? 1 : 0}
        data-saved-ring=""
      />
    </svg>
  );
}

const BUTTON = "press flex min-h-11 items-center justify-center gap-2 rounded-full px-5 text-[15px] font-semibold leading-[20px] text-ink";

/** `count` is null until the browser's own list has been read. */
export function Backup({ count, locale, className = "" }: { count: number | null; locale: Locale; className?: string }) {
  const words = savedWords(locale);
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useId();
  // Over the page on a wide screen: a press outside or Escape puts it away, as with the header's menu. At the foot of a
  // phone what opens comes up clear of the tab bar.
  useEffect(() => {
    if (!open) return;
    root.current?.scrollIntoView({ behavior: scrollBehavior(), block: "nearest" });
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key !== "Escape" : !matchMedia("(min-width: 961px)").matches || root.current?.contains(event.target as Node))
        return;
      setOpen(false);
      if (event instanceof KeyboardEvent) button.current?.focus();
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  const say = (failure: unknown, fallback: string) => setError(failure instanceof Error && failure.message ? storeMessage(failure.message, locale) : fallback);
  const doExport = () => {
    try {
      const url = URL.createObjectURL(new Blob([JSON.stringify(exportBundle(), null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = backupName(new Date());
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setError(null);
    } catch (failure) {
      say(failure, words.exportFailed);
    }
  };
  const doImport = async (chosen?: File) => {
    if (!chosen) return;
    setNotice(null);
    try {
      if (chosen.size > IMPORT_MAX_CHARS * 4) throw new Error(words.tooLarge);
      const result = importBundle(await chosen.text());
      const skipped = result.starredSkipped + result.readSkipped;
      setNotice(
        fill(words.imported, { starredAdded: result.starredAdded, readAdded: result.readAdded }) +
          (skipped ? fill(words.importSkipped, { skipped }) : "") +
          (result.themeApplied || result.fontApplied ? words.importAppearance : "") +
          words.stop,
      );
      setError(result.readFailed ? words.readsNotSaved : null);
    } catch (failure) {
      say(failure, words.importFailed);
    } finally {
      if (file.current) file.current.value = "";
    }
  };
  return (
    <aside
      ref={root}
      aria-label={words.where}
      className={`flex scroll-mb-[calc(96px+env(safe-area-inset-bottom))] flex-wrap items-center gap-x-3 max-lg:card max-lg:p-4 lg:relative ${className}`}
      data-saved-device=""
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen(!open)}
        className={`${BUTTON} order-2 bg-bg lg:bg-surface lg:pl-[18px] lg:pr-3.5 lg:shadow-[var(--shadow-card)]`}
      >
        {words.backup}
        <Icon name="chevronDown" size={16} className={`text-ink-4 transition-transform duration-200 ${open ? "rotate-180" : ""}`} />
      </button>
      {/* On a phone its parts stand in the card, how many are saved always and the rest once it is open. */}
      <div
        id={panel}
        className={`contents lg:absolute lg:right-0 lg:top-[calc(100%+8px)] lg:z-30 lg:w-[320px] lg:rounded-card lg:bg-raised lg:p-5 lg:shadow-[var(--shadow-pop)] ${open ? "lg:block lg:anim-drop-in" : "lg:hidden"}`}
      >
        <div className="order-1 flex min-w-0 flex-1 items-center gap-3 lg:gap-4">
          <Ring count={count ?? 0} drawn={count !== null} />
          <div className="min-w-0">
            <p className="num text-[22px] font-bold leading-[28px] text-ink" data-saved-count="">
              {count ?? "–"}
              <span className="text-[15px] font-normal leading-[20px] text-ink-2"> / {STARRED_LIMIT}</span>
            </p>
            <p className="text-[15px] leading-[20px] text-ink-2">{words.onDevice}</p>
          </div>
        </div>
        {open && (
          <div className="order-3 flex basis-full flex-col gap-2 pt-3.5">
            <p className="text-[15px] leading-[22px] text-ink-2">{words.moveHint}</p>
            <button type="button" className={`${BUTTON} mt-1 bg-bg`} onClick={doExport}>
              {words.exportFile}
            </button>
            <button type="button" className={`${BUTTON} bg-bg`} onClick={() => file.current?.click()}>
              {words.importFile}
            </button>
            <input
              ref={file}
              type="file"
              accept="application/json,.json"
              aria-label={words.importLabel}
              className="sr-only"
              onChange={(event) => void doImport(event.target.files?.[0])}
            />
            {notice && (
              <p role="status" className="pt-1.5 text-[15px] leading-[22px] text-ink-2">
                {notice}
              </p>
            )}
            {error && (
              <p role="alert" className="pt-1.5 text-[15px] leading-[22px] text-hot">
                {error}
              </p>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}
