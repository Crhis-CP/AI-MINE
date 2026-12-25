// The phone's action bar (TASK-1043): what a reader can do with the page, at the foot of the screen, stepping aside
// while they read down. One bar for an article, an event and a law; each page puts its own buttons in it.
import { type ReactNode, useEffect, useState } from "react";
import { onTheWay } from "../lib/scroll.ts";

/** A large button in the bar, or beside a headline on a wide screen; on the narrowest phones two of them still fit in one row. */
export const ACTION =
  "press over inline-flex min-h-12 items-center justify-center gap-2 whitespace-nowrap rounded-full px-5 text-[17px] font-semibold max-[359px]:px-2";

/** Whether the bar steps aside: while the reader moves down, not near the top or the end, nor when a choice takes them there. */
function useAsideWhileReading(): boolean {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    let last = window.scrollY;
    let frame = 0;
    const update = () => {
      frame = 0;
      const y = window.scrollY;
      const end = document.documentElement.scrollHeight - window.innerHeight;
      if (onTheWay() || y < 80 || y > end - 120) {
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

/** `className` lays the buttons out. */
export function PhoneActionBar({ label, className = "", children }: { label: string; className?: string; children: ReactNode }) {
  const hidden = useAsideWhileReading();
  return (
    <nav
      aria-label={label}
      data-foot-bar=""
      className={`pointer-events-none fixed inset-x-0 bottom-0 z-40 px-3 pb-[max(10px,calc(env(safe-area-inset-bottom)-10px))] turn has-[:focus-visible]:translate-y-0 lg:hidden ${hidden ? "translate-y-full" : ""}`}
    >
      <div className={`glass pointer-events-auto mx-auto grid max-w-[480px] rounded-full ${className}`}>{children}</div>
    </nav>
  );
}
