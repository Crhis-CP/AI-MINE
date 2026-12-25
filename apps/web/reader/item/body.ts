// The article text is read by the browser, never rendered on the server (TASK-0673: reprinted text stays out of
// what search engines index; /api/ is disallowed to crawlers). It comes from the site's own reading answer
// (/api/site/items/:id, or /original), under the site's full-text permission: public v3 never carries a body here
// (every source is syndicate_fulltext=false), see TASK-0901. The rules are the old page's
// (app/features/item/deferred-body.ts and on-demand-translation.ts):
// - the text of another revision is not shown under this title: the page's data is re-read once instead;
// - while the page shows the original or a partial translation of an item being translated on demand (TASK-0769),
//   the site answer is looked at every 10 s for the first 5 min it is on the screen; what has become ready is offered,
//   never put in the place of what is being read (routes/item.tsx).
import { useEffect, useRef, useState } from "react";
import { useRevalidator } from "react-router";
import { apiFetch } from "../../app/lib/http.ts";
import { useRetrying } from "../shell/Offline.tsx";

export type BodyText = { zh: string | null; original: string | null; zhKind: "translation" | "original" | null; complete: boolean };
export type OutlineEntry = { id: string; text: string; level: number };
export type BodyState = "ready" | "loading" | "failed";
/** A social post's quoted text and its translation, read with the body (they carry the source's permission). */
export type QuotedText = { text: string; translation: string | null };
type Loaded = { body: BodyText | null; outline: OutlineEntry[]; revision: number; quoted: QuotedText | null };
/**
 * Where a text is read, and what the page's data says it is: a translation made or finished while the page is open
 * changes `key`, which reads it again (TASK-0769). `lang` is the reading asked for.
 */
export type TextAt = { path: string; revision: number; key: string; lang: "zh" | "original" };
export type ShownText = Loaded & Pick<TextAt, "key" | "lang">;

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

/** Texts already read: the way back, and the way back to the other language. In this tab's memory only. */
const read = new Map<string, Loaded>();
const KEPT = 12;
const reading = new Map<string, Promise<Loaded>>();

/** Reads a text, or joins whoever is reading it already: a press on 原文 asks for it before the page has turned. */
export function readText({ path, key, revision }: TextAt): Promise<Loaded> {
  const kept = read.get(key);
  if (kept) return Promise.resolve(kept);
  let asked = reading.get(key);
  if (!asked) {
    asked = (async () => {
      // no-cache: revalidate with the ETag, so a copy older than the page's own data is never shown.
      const response = await apiFetch(path, { cache: "no-cache", signal: AbortSignal.timeout(15_000), baseUrl: window.location.origin });
      if (!response.ok) throw new Error("body unavailable");
      const value = readLoaded(await response.json());
      if (!value) throw new Error("body malformed");
      if (value.revision === revision) {
        read.set(key, value);
        if (read.size > KEPT) read.delete(read.keys().next().value!);
      }
      return value;
    })().finally(() => reading.delete(key));
    reading.set(key, asked);
  }
  return asked;
}

/**
 * The text at `at`, read once the page is open. Until it is there the page keeps the text it has of the same item (`of`),
 * if any; `late` says that it came while the reader was waiting. What could not be read is tried again by itself.
 */
export function useBodyText(at: TextAt | null, of: string): { text: ShownText | null; state: BodyState; late: boolean; busy: boolean; retry: () => void } {
  const key = at?.key ?? null;
  const [held, setHeld] = useState<{ of: string; text: ShownText } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const { revalidate } = useRevalidator();
  const reread = useRef(revalidate);
  reread.current = revalidate;
  const again = useRef<string | null>(null);
  const kept = key ? read.get(key) : undefined;
  // What was there when the page came.
  const [first] = useState(() => (kept ? key : null));
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for all of `at`; `attempt` asks once more.
  useEffect(() => {
    if (!at) return;
    let left = false;
    setBusy(true);
    readText(at)
      .then((value) => {
        if (left) return;
        if (value.revision !== at.revision) {
          if (again.current === at.key) throw new Error("revision moved");
          again.current = at.key;
          return void reread.current().then(() => !left && setAttempt((n) => n + 1));
        }
        setFailed(null);
        setHeld({ of, text: { ...value, key: at.key, lang: at.lang } });
      })
      .catch(() => {
        if (!left) setFailed(at.key);
      })
      .finally(() => {
        if (!left) setBusy(false);
      });
    return () => {
      left = true;
    };
  }, [key, attempt]);
  const retry = () => setAttempt((n) => n + 1);
  const missing = key !== null && failed === key && !kept && held?.text.key !== key;
  useRetrying(missing, retry);
  if (!at) return { text: null, state: "ready", late: false, busy, retry };
  const now = held?.text.key === at.key ? held.text : kept ? { ...kept, key: at.key, lang: at.lang } : null;
  if (now) return { text: now, state: "ready", late: now.key !== first, busy, retry };
  // A text that has been changed since is not shown for longer than it takes to read the new one.
  const old = held?.of === of && !(missing && held.text.revision !== at.revision) ? held.text : null;
  return { text: old, state: missing ? "failed" : "loading", late: false, busy, retry };
}

const LOOK_MS = 10_000;
const LOOKS = 30;

/** What the page's data says about its translation: a change means the page should be loaded again. */
export const translationSeen = (readingState: string, complete: boolean | undefined) => `${readingState}:${complete === true}`;

/** Whether what the page waits for is there: `seen` is what its data says now, so taking it over ends the wait. */
export function useTranslationArrival(path: string | null, waiting: boolean, seen: string): boolean {
  const [ready, setReady] = useState<string | null>(null);
  const here = `${path} ${seen}`;
  const arrived = waiting && ready === here;
  useEffect(() => {
    if (!waiting || !path || arrived) return;
    const controller = new AbortController();
    let looks = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      if (document.visibilityState === "visible") {
        looks++;
        try {
          const response = await apiFetch(path, {
            cache: "no-cache",
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
            baseUrl: window.location.origin,
          });
          if (response.ok) {
            const { readingState, body } = (await response.json()) as { readingState?: unknown; body?: { complete?: unknown } | null };
            if (controller.signal.aborted) return;
            if (typeof readingState === "string" && translationSeen(readingState, body?.complete === true) !== seen) return setReady(here);
          }
        } catch {
          if (controller.signal.aborted) return;
        }
      }
      if (looks < LOOKS) timer = setTimeout(() => void look(), LOOK_MS);
    };
    timer = setTimeout(() => void look(), LOOK_MS);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [path, waiting, seen, arrived, here]);
  return arrived;
}
