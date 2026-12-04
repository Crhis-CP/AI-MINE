import { useEffect, useRef } from "react";
import { useRevalidator } from "react-router";
import { apiFetch } from "../../lib/http.ts";

/** How often the page looks again, and for how long it waits before leaving the original on screen. */
const LOOK_MS = 10_000;
const WAIT_MS = 5 * 60_000;

/** What the page's data says about its translation: a change means the page should be loaded again. */
export const translationSeen = (readingState: string, complete: boolean | undefined) => `${readingState}:${complete === true}`;

/**
 * A non-selected foreign item is translated once a reader opens it (TASK-0768): the opening is counted like any page
 * view and the worker asks for the translation within about a minute. While the page shows the original, or a part of
 * the translation (a long body is saved segment by segment and finished by a retry), this reads the item again every
 * few seconds (with its ETag, so an unchanged answer is a 304) and reloads the page's data whenever its translation
 * state moved on, so the Chinese text replaces the original, then the complete text the partial one, without a
 * click. `seen` is the page's own state (translationSeen); new data starts a new wait. The translation is kept: every
 * later reader gets it at once.
 */
export function useTranslationArrival(path: string | null, waiting: boolean, seen: string) {
  // The revalidator's identity follows navigation state; the wait must not restart because of it.
  const revalidator = useRevalidator();
  const revalidate = useRef(revalidator.revalidate);
  revalidate.current = revalidator.revalidate;
  useEffect(() => {
    if (!waiting || !path) return;
    const controller = new AbortController();
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      try {
        const response = await apiFetch(path, {
          cache: "no-cache",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
          baseUrl: window.location.origin,
        });
        if (response.ok) {
          const { readingState, body } = (await response.json()) as { readingState?: unknown; body?: { complete?: unknown } | null };
          if (controller.signal.aborted) return;
          if (typeof readingState === "string" && translationSeen(readingState, body?.complete === true) !== seen) return void revalidate.current();
        }
      } catch {
        if (controller.signal.aborted) return;
      }
      if (Date.now() - started < WAIT_MS) timer = setTimeout(() => void look(), LOOK_MS);
    };
    timer = setTimeout(() => void look(), LOOK_MS);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [path, waiting, seen]);
}
