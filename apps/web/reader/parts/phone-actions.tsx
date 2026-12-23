// The phone's action bar (TASK-1043): what a reader can do with the page, at the foot of the screen, stepping aside
// while they read down. One bar for an article, an event and a law; each page puts its own buttons in it.
import { type ReactNode, useEffect, useState } from "react";

/** A large button in the bar, or beside a headline on a wide screen; on the narrowest phones two of them still fit in one row. */
export const ACTION =
  "press inline-flex min-h-12 items-center justify-center gap-2 whitespace-nowrap rounded-full px-5 text-[17px] font-semibold max-[359px]:px-2";

/** Whether the bar steps aside: while the reader moves down, not near the top or the end. */
function useAsideWhileReading(): boolean {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    let last = window.scrollY;
    let frame = 0;
    const update = () => {
      frame = 0;
      const y = window.scrollY;
      const end = document.documentElement.scrollHeight - window.innerHeight;
      if (y < 80 || y > end - 120) {
        setHidden(false);
        last = y;
      } else if (Math.abs(y - last) > 6) {
        setHidden(y > last);
        last = y;
      }
    };
    const scroll = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };
    window.addEventListener("scroll", scroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", scroll);
    };
  }, []);
  return hidden;
}

/** `className` lays the buttons out; `error` is said above the bar, where the press that failed was. */
export function PhoneActionBar({ label, className = "", error, children }: { label: string; className?: string; error?: string | null; children: ReactNode }) {
  const hidden = useAsideWhileReading();
  return (
    <nav
      aria-label={label}
      className={`pointer-events-none fixed inset-x-0 bottom-0 z-40 px-3 pb-[max(10px,calc(env(safe-area-inset-bottom)-10px))] transition-transform duration-300 ease-[var(--ease-ios)] focus-within:translate-y-0 lg:hidden motion-reduce:transition-none ${hidden ? "translate-y-full" : ""}`}
    >
      {error && (
        <p role="alert" className="glass pointer-events-auto mx-auto mb-2 max-w-[480px] rounded-card px-4 py-2 text-[15px] leading-[22px] text-hot">
          {error}
        </p>
      )}
      <div className={`glass pointer-events-auto mx-auto grid max-w-[480px] rounded-full ${className}`}>{children}</div>
    </nav>
  );
}
