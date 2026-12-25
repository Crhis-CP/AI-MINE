// The way to take what is saved here to another device (TASK-0944, TASK-1043): one file out, one file in. A card at the
// foot of the page on a phone, where what it offers comes up over the page; beside the tabs on a wide screen.
import { useRef } from "react";
import { exportBundle, IMPORT_MAX_CHARS, importBundle } from "../../app/lib/backup.ts";
import { KEYS, readAfresh, readRaw, STARRED_LIMIT, writeRaw } from "../../app/lib/local-state.ts";
import { getTracking } from "../../app/lib/tracking.ts";
import { type Locale, wordsFor } from "../i18n/locale.ts";
import { glide } from "../lib/motion.ts";
import { Menu, MenuItem } from "../parts/menu.tsx";
import { useSay } from "../parts/toast.tsx";
import { Icon } from "../shell/icons.tsx";
import { savedPage } from "./fresh.ts";
import { backupName, ringOffset } from "./list.ts";
import { savedWords, storeMessage } from "./words.ts";

const R = 26;
const ROUND = 2 * Math.PI * R;
/** From here on the reader has to know that there is an end to it. */
const NEAR = STARRED_LIMIT * 0.8;

/** How much of this device's room for saves is used. */
const Room = ({ count, className }: { count: number; className: string }) => (
  <p className={`num flex items-center gap-3 text-[22px] font-bold leading-[28px] text-ink ${className}`} data-saved-count="">
    <svg aria-hidden="true" viewBox="0 0 64 64" fill="none" className="size-11 flex-none">
      <circle cx="32" cy="32" r={R} stroke="var(--bg-sunk)" strokeWidth="6" />
      <circle
        cx="32"
        cy="32"
        r={R}
        stroke="var(--gold)"
        strokeWidth="6"
        strokeLinecap="round"
        strokeDasharray={ROUND.toFixed(1)}
        strokeDashoffset={ringOffset(count, STARRED_LIMIT, ROUND).toFixed(1)}
        transform="rotate(-90 32 32)"
        data-saved-ring=""
      />
    </svg>
    <span>
      {count}
      <span className="text-[15px] font-normal leading-[20px] text-ink-2"> / {STARRED_LIMIT}</span>
    </span>
  </p>
);

/** Notes everything a backup can bring in; what it returns makes it so again. */
function allNow(): () => void {
  const before = [KEYS.starred, KEYS.read, KEYS.tracking, KEYS.theme, KEYS.font].map((key) => [key, readRaw(key)] as const);
  return () => {
    for (const [key, value] of before) writeRaw(key, value);
    readAfresh();
  };
}

const BUTTON = "press group inline-flex min-h-11 items-center gap-2 rounded-full text-[15px] font-semibold leading-[20px] text-ink";

/** `count` is null until the browser's own list has been read. */
export function Backup({ count, locale, className = "" }: { count: number | null; locale: Locale; className?: string }) {
  const words = savedWords(locale);
  const say = useSay();
  const file = useRef<HTMLInputElement>(null);
  const failed = (failure: unknown, fallback: string) =>
    say(failure instanceof Error && failure.message ? storeMessage(failure.message, locale) : fallback, { alert: true });
  const doExport = () => {
    try {
      const url = URL.createObjectURL(new Blob([JSON.stringify(exportBundle(), null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = backupName(new Date());
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      say(words.exported);
    } catch (failure) {
      failed(failure, words.exportFailed);
    }
  };
  const doImport = async (chosen?: File) => {
    if (!chosen) return;
    try {
      if (chosen.size > IMPORT_MAX_CHARS * 4) throw new Error(words.tooLarge);
      const text = await chosen.text();
      const back = allNow(),
        places = () => JSON.stringify(getTracking().marks),
        stood = places();
      // The button pressed gives way to another where the first is kept here, or the last taken back.
      const change = <T,>(make: () => T): T => {
        const made = glide(savedPage(), make);
        if (!count) file.current?.parentElement?.querySelector("button")?.focus({ preventScroll: true });
        return made;
      };
      const report = change(() => importBundle(text));
      const { starredAdded, readAdded, themeApplied, fontApplied, readFailed } = report;
      const changed = starredAdded || readAdded || themeApplied || fontApplied || places() !== stood;
      say(words.imported(report), { alert: readFailed, action: changed ? { label: wordsFor(locale).undo, act: () => change(back) } : undefined });
    } catch (failure) {
      failed(failure, words.importFailed);
    } finally {
      if (file.current) file.current.value = "";
    }
  };
  const near = count !== null && count >= NEAR;
  return (
    <aside
      aria-label={words.where}
      data-glide="backup"
      className={`${count === 0 ? "max-lg:justify-self-center" : "flex items-center justify-between gap-3 max-lg:card max-lg:p-4"} ${className}`}
      data-saved-device=""
    >
      <input ref={file} type="file" accept="application/json,.json" hidden onChange={(event) => void doImport(event.target.files?.[0])} />
      {/* With nothing kept here there is nothing to take away, only something to bring. */}
      {count === 0 ? (
        <button type="button" className={`${BUTTON} bg-surface px-[18px] shadow-[var(--shadow-card)]`} onClick={() => file.current?.click()}>
          {words.importFile}
        </button>
      ) : (
        <>
          {near ? <Room count={count} className="lg:hidden" /> : <p className="text-[15px] leading-[22px] text-ink-2 lg:hidden">{words.onDevice}</p>}
          <Menu
            label={words.backup}
            trigger={
              <>
                {words.backup}
                <Icon name="chevronDown" size={16} className="turn text-ink-4 group-aria-expanded:rotate-180" />
              </>
            }
            className={`${BUTTON} bg-bg pl-[18px] pr-3.5 lg:bg-surface lg:shadow-[var(--shadow-card)]`}
            panel="bottom-[calc(100%+8px)] right-0 w-[300px] origin-bottom-right lg:bottom-auto lg:top-[calc(100%+8px)] lg:origin-top-right"
          >
            {(close) => {
              const then = (act: () => void) => () => {
                close();
                act();
              };
              return (
                <>
                  {near && <Room count={count} className="px-2.5 pt-1.5 max-lg:hidden" />}
                  <p className="px-2.5 pb-2 pt-1.5 text-[15px] leading-[22px] text-ink-2">{words.moveHint}</p>
                  <MenuItem onSelect={then(doExport)}>{words.exportFile}</MenuItem>
                  <MenuItem onSelect={then(() => file.current?.click())}>{words.importFile}</MenuItem>
                </>
              );
            }}
          </Menu>
        </>
      )}
    </aside>
  );
}
