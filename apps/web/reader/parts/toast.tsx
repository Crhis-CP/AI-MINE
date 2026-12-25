// A few words at the foot of the screen saying that something was done, could not be, or is so just now, with one thing
// to do about it where there is one, such as taking it back. They come up over the page, so nothing on it moves for
// them; there is one such place for the whole site, and one thing in it at a time.
import { createContext, type ReactNode, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from "react";
import { usePresence } from "./motion.tsx";

type Action = { label: string; act: () => void };
/** `alert` where it cannot wait. `turn` counts how often the same words were called for: they answer each time. */
export type Line = { text: string; action?: Action; alert?: boolean; turn?: number };
/** Says something that goes by itself; the action is usually what takes back what was done. */
export type Say = (text: string, more?: Omit<Line, "text">) => void;

function Foot({ line, onRest }: { line: Line | null; onRest: (resting: boolean) => void }) {
  const { ref, mounted, on } = usePresence<HTMLDivElement>(line !== null);
  // What it said stays in it while it goes.
  const last = useRef(line);
  if (line) last.current = line;
  const shown = last.current;
  return (
    <div
      role={mounted && shown?.alert ? "alert" : "status"}
      className="pointer-events-none fixed inset-x-4 bottom-[calc(80px+env(safe-area-inset-bottom))] z-50 flex justify-center text-[15px] leading-[22px] lg:bottom-8"
    >
      {mounted && shown && (
        <div
          ref={ref}
          data-on={on}
          onPointerEnter={() => onRest(true)}
          onPointerLeave={() => onRest(false)}
          className="foot-line notice pointer-events-auto flex max-w-[560px] items-center gap-4 rounded-panel bg-ink px-4 text-bg shadow-[var(--shadow-pop)]"
        >
          <span key={`${shown.turn} ${shown.text}`} className={`py-2 ${(shown.turn ?? 0) > 1 ? "nudge" : "fade-in"}`}>
            {shown.text}
          </span>
          {shown.action && (
            <button type="button" className="press -mr-2 min-h-11 shrink-0 px-2 font-semibold text-[var(--foot-action)]" onClick={shown.action.act}>
              {shown.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** For a layer that lies over the page and its foot: put the first in it, call the second to say something there. */
export function useToast(standing: Line | null = null): [ReactNode, Say] {
  const [said, setSaid] = useState<Line | null>(null);
  const [resting, setResting] = useState(false);
  useEffect(() => {
    if (!said || resting) return;
    // A sentence, or something to press, stays longer than a word.
    const timer = setTimeout(() => setSaid(null), said.action ? 6000 : said.alert || said.text.length > 12 ? 3600 : 1800);
    return () => clearTimeout(timer);
  }, [said, resting]);
  // What cannot wait does not wait for a sentence to end.
  const urgent = standing?.alert ? `${standing.turn} ${standing.text}` : null;
  useEffect(() => {
    if (urgent) setSaid(null);
  }, [urgent]);
  const say = useCallback<Say>((text, more) => {
    const action = more?.action;
    setSaid({
      ...more,
      text,
      action: action && {
        label: action.label,
        act: () => {
          setSaid(null);
          action.act();
        },
      },
    });
  }, []);
  return [<Foot key="foot" line={said ?? standing} onRest={setResting} />, say];
}

type Held = { say: Say; hold: (id: string, line: Line | null) => void };
const FootContext = createContext<Held>({ say: () => {}, hold: () => {} });

/** The foot of every page. */
export function FootProvider({ children }: { children: ReactNode }) {
  const [standing, setStanding] = useState<ReadonlyMap<string, Line>>(new Map());
  const hold = useCallback((id: string, line: Line | null) => {
    setStanding((now) => {
      if (!line && !now.has(id)) return now;
      const next = new Map(now);
      next.delete(id);
      if (line) next.set(id, line);
      return next;
    });
  }, []);
  const lines = [...standing.values()];
  const [foot, say] = useToast(lines.find((line) => line.alert) ?? lines.at(-1) ?? null);
  const held = useMemo(() => ({ say, hold }), [say, hold]);
  return (
    <FootContext.Provider value={held}>
      {children}
      {foot}
    </FootContext.Provider>
  );
}

export const useSay = (): Say => useContext(FootContext).say;

/** Something that is said for as long as it is so; what is said in passing takes its place for a moment. */
export function useStanding(line: Line | null): void {
  const { hold } = useContext(FootContext);
  const id = useId();
  const act = useRef<(() => void) | undefined>(undefined);
  act.current = line?.action?.act;
  const { text, alert, turn } = line ?? {};
  const label = line?.action?.label;
  useEffect(() => {
    hold(id, text === undefined ? null : { text, alert, turn, action: label ? { label, act: () => act.current?.() } : undefined });
  }, [hold, id, text, alert, turn, label]);
  useEffect(() => () => hold(id, null), [hold, id]);
}
