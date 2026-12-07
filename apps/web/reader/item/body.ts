// The article text is read by the browser, never rendered on the server (TASK-0673: reprinted text stays out of
// what search engines index; /api/ is disallowed to crawlers). It comes from the site's own reading answer
// (/api/site/items/:id, or /original), under the site's full-text permission: public v3 never carries a body here
// (every source is syndicate_fulltext=false), see TASK-0901. The rules are the old page's
// (app/features/item/deferred-body.ts and on-demand-translation.ts):
// - the text of another revision is not shown under this title: the page's data is re-read once instead;
// - while the page shows the original or a partial translation of an item being translated on demand (TASK-0769),
//   the site answer is looked at every 10 s for 5 min, and the page re-read when its translation state moved on.
import { useEffect, useRef, useState } from "react";
import { useRevalidator } from "react-router";
import { apiFetch } from "../../app/lib/http.ts";

export type BodyText = { zh: string | null; original: string | null; zhKind: "translation" | "original" | null; complete: boolean };
export type OutlineEntry = { id: string; text: string; level: number };
export type BodyState = "ready" | "loading" | "failed";
/** A social post's quoted text and its translation, read with the body (they carry the source's permission). */
export type QuotedText = { text: string; translation: string | null };
type Loaded = { body: BodyText | null; outline: OutlineEntry[]; revision: number; quoted: QuotedText | null };

/** The site address of this page's text: the Chinese address reads the Chinese reading, /original the original one. */
export function sitePath(id: string, original: boolean): string {
  return `/api/site/items/${encodeURIComponent(id)}${original ? "/original" : ""}?readingGroups=reports-v1`;
}

function readLoaded(value: unknown): Loaded | null {
  if (!value || typeof value !== "object") return null;
  const { body, outline, revision, x } = value as Record<string, unknown>;
  if (typeof revision !== "number" || !Array.isArray(outline) || (body !== null && typeof body !== "object")) return null;
  const text = (v: unknown) => v === null || typeof v === "string";
  let read: BodyText | null = null;
  if (body) {
    const { zh, original, zhKind, complete } = body as Record<string, unknown>;
    if (!text(zh) || !text(original)) return null;
    read = {
      zh: zh as string | null,
      original: original as string | null,
      zhKind: zhKind === "translation" || zhKind === "original" ? zhKind : null,
      complete: complete === true,
    };
  }
  const entries = outline.filter(
    (entry): entry is OutlineEntry =>
      !!entry && typeof entry === "object" && typeof (entry as OutlineEntry).id === "string" && typeof (entry as OutlineEntry).text === "string",
  );
  const quote = x && typeof x === "object" ? (x as { quoted?: unknown }).quoted : null;
  const { text: quotedText, translation } = (quote && typeof quote === "object" ? quote : {}) as Record<string, unknown>;
  return {
    body: read,
    outline: entries.map((entry) => ({ id: entry.id, text: entry.text, level: typeof entry.level === "number" ? entry.level : 2 })),
    revision,
    quoted: typeof quotedText === "string" ? { text: quotedText, translation: typeof translation === "string" ? translation : null } : null,
  };
}

/**
 * Read the text once the page is open. `key` names what the page's data says the text is (item, revision, address,
 * which languages it holds, whether complete): a change reads it again.
 */
export function useBodyText(
  path: string | null,
  revision: number,
  key: string | null,
): { text: { body: BodyText | null; outline: OutlineEntry[]; quoted: QuotedText | null } | null; state: BodyState; retry: () => void } {
  const [loaded, setLoaded] = useState<{ key: string; value: Loaded } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const revalidator = useRevalidator();
  const revalidate = useRef(revalidator.revalidate);
  revalidate.current = revalidator.revalidate;
  const reloaded = useRef<string | null>(null);
  useEffect(() => {
    if (!key || !path || attempt < 0) return;
    const controller = new AbortController();
    setFailed(null);
    void (async () => {
      try {
        // no-cache: revalidate with the ETag, so a copy older than the page's own data is never shown.
        const response = await apiFetch(path, {
          cache: "no-cache",
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
          baseUrl: window.location.origin,
        });
        if (!response.ok) throw new Error("body unavailable");
        const value = readLoaded(await response.json());
        if (!value) throw new Error("body malformed");
        if (controller.signal.aborted) return;
        if (value.revision !== revision) {
          if (reloaded.current === key) throw new Error("revision moved");
          reloaded.current = key;
          void revalidate.current();
          return;
        }
        setLoaded({ key, value });
      } catch {
        if (!controller.signal.aborted) setFailed(key);
      }
    })();
    return () => controller.abort();
  }, [key, path, revision, attempt]);
  const retry = () => setAttempt((n) => n + 1);
  if (!key) return { text: null, state: "ready", retry };
  if (loaded?.key === key) return { text: { body: loaded.value.body, outline: loaded.value.outline, quoted: loaded.value.quoted }, state: "ready", retry };
  return { text: null, state: failed === key ? "failed" : "loading", retry };
}

const LOOK_MS = 10_000;
const WAIT_MS = 5 * 60_000;

/** What the page's data says about its translation: a change means the page should be loaded again. */
export const translationSeen = (readingState: string, complete: boolean | undefined) => `${readingState}:${complete === true}`;

export function useTranslationArrival(path: string | null, waiting: boolean, seen: string) {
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
