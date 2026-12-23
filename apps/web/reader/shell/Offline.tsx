// With no network the page the reader has stays in front of them (TASK-1071): a line says so, and a way within the site
// is not taken while nothing at its end could be read.
import { useEffect, useState, useSyncExternalStore } from "react";
import { useBlocker, useLocation } from "react-router";
import { localeOf, wordsFor } from "../i18n/locale.ts";

function listen(changed: () => void): () => void {
  window.addEventListener("online", changed);
  window.addEventListener("offline", changed);
  return () => {
    window.removeEventListener("online", changed);
    window.removeEventListener("offline", changed);
  };
}
const offlineNow = () => !navigator.onLine;

/** Whether `error` is a request that never reached the site, as each browser words it; the site itself is not to blame. */
export const unreached = (error: unknown): boolean => error instanceof TypeError && /fetch|network|load failed/i.test(error.message);

export function OfflineNotice() {
  const words = wordsFor(localeOf(useLocation().pathname));
  const offline = useSyncExternalStore(listen, offlineNow, () => false);
  const blocker = useBlocker(({ currentLocation: here, nextLocation: there }) => offlineNow() && here.pathname + here.search !== there.pathname + there.search);
  // How often something was pressed in vain: the line answers each time.
  const [pressed, setPressed] = useState(0);
  useEffect(() => {
    if (blocker.state !== "blocked") return;
    blocker.reset();
    setPressed((n) => n + 1);
  }, [blocker]);
  useEffect(() => {
    if (!offline) setPressed(0);
  }, [offline]);
  if (!offline) return null;
  // Where a page says that something was done (item/tools.tsx): it is said for as long as it lasts.
  return (
    <div
      role="alert"
      className="pointer-events-none fixed inset-x-4 bottom-[calc(80px+env(safe-area-inset-bottom))] z-40 flex justify-center text-[15px] leading-[22px] lg:bottom-8"
    >
      <p key={pressed} className="rise-in rounded-panel bg-ink px-4 py-2 text-bg shadow-[var(--shadow-pop)]">
        {pressed ? words.offlinePressed : words.offline}
      </p>
    </div>
  );
}
