// A page that may be read for a long time, or left open and come back to, keeps to what the site says now.
import { useEffect, useRef } from "react";
import { useRevalidator } from "react-router";
import { apiFetch } from "../../shared/http.ts";

const AWAY = 60_000,
  WHILE_OPEN = 5 * 60_000;
/**
 * A page left open does not go on saying what the site no longer says: when the reader comes back to it, and now and then
 * while they are on it, `path` is asked again, and the page is read afresh once the answer has another `version` or is
 * gone. No answer changes nothing. Where `path` is only a part of the page, `take` puts the new answer in its place
 * instead; a part that could not be read has no version, and nothing to ask about.
 */
export function useStillTrue(path: string, version: string | null, take?: (answer: unknown) => Promise<void>) {
  const { revalidate } = useRevalidator();
  const changed = useRef<(answer: unknown) => Promise<void>>(revalidate);
  changed.current = take ?? revalidate;
  useEffect(() => {
    if (version === null) return;
    let asked = Date.now();
    const leaving = new AbortController();
    const ask = async () => {
      if (document.visibilityState !== "visible" || Date.now() - asked < AWAY) return;
      asked = Date.now();
      try {
        const response = await apiFetch(path, { cache: "no-cache", signal: AbortSignal.any([leaving.signal, AbortSignal.timeout(15_000)]) });
        if (!response.ok && response.status !== 404 && response.status !== 410) return;
        const answer = response.ok ? ((await response.json()) as { content_version?: string }) : null;
        if (answer?.content_version !== version) await changed.current(answer);
      } catch {}
    };
    document.addEventListener("visibilitychange", ask);
    const timer = setInterval(ask, WHILE_OPEN);
    return () => {
      leaving.abort();
      document.removeEventListener("visibilitychange", ask);
      clearInterval(timer);
    };
  }, [path, version]);
}
