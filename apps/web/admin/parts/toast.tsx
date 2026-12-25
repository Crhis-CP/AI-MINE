// A tiny toast stack for admin command results (no dependency, one instance in the admin layout).
import { useEffect, useState } from "react";
import { LEAVE_MS } from "./leaving.tsx";

type Tone = "ok" | "error" | "info";
interface Item {
  id: number;
  text: string;
  tone: Tone;
  leaving?: boolean;
}

let listeners: Array<(items: Item[]) => void> = [];
let items: Item[] = [];
let seq = 0;

function show(next: Item[]) {
  items = next;
  for (const l of listeners) l(items);
}

export function toast(text: string, tone: Tone = "info") {
  const id = ++seq;
  show([...items, { id, text, tone }].slice(-4));
  setTimeout(
    () => {
      show(items.map((i) => (i.id === id ? { ...i, leaving: true } : i)));
      setTimeout(() => show(items.filter((i) => i.id !== id)), LEAVE_MS);
    },
    tone === "error" ? 6500 : 3200,
  );
}

export function Toaster() {
  const [list, setList] = useState<Item[]>([]);
  useEffect(() => {
    listeners.push(setList);
    return () => {
      listeners = listeners.filter((l) => l !== setList);
    };
  }, []);
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-4 z-[80] flex flex-col items-center px-4" role="status" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} className="toast-room" data-leaving={t.leaving ? "" : undefined}>
          <div className="min-h-0">
            <p
              className={`pointer-events-auto mt-2 max-w-md rounded-card px-4 py-2.5 text-[13.5px] shadow-lg ring-1 backdrop-blur ${
                t.tone === "error"
                  ? "bg-hot text-white ring-hot/40"
                  : t.tone === "ok"
                    ? "bg-ink text-bg ring-line-strong"
                    : "bg-surface text-ink ring-line-strong"
              }`}
            >
              {t.text}
            </p>
          </div>
        </div>
      ))}
    </div>
  );
}
