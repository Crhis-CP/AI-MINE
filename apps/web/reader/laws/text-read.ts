// Reading the full text on from where the page opened (TASK-1071): the browser asks the site's own reading answers for
// the rest of a language, for another language, and for the comparison with another copy. An answer about anything but
// the copy on the page means the document has moved on: the page is then read again as a whole.
import { useEffect, useRef, useState } from "react";
import { useRevalidator } from "react-router";
import { siteShapes } from "../lib/shapes.ts";
import { apiFetch } from "../../shared/http.ts";
import { changesOf, type LawText, pageOf, type TextBlock, type TextChanges, type TextLanguage, type TextPage } from "./text-model.ts";

export interface Stream {
  rows: TextBlock[];
  total: number;
  /** Where the next page starts; null at the end, and before the first page. */
  next: string | null;
  excerpt: boolean;
  state: "unread" | "busy" | "ready" | "failed";
}
const UNREAD: Stream = { rows: [], total: 0, next: null, excerpt: false, state: "unread" };

class MovedOn extends Error {}

const PAGE = 50;
/** Read on by itself up to here; a longer text goes on when asked. */
const AT_ONCE = 600;

async function get(path: string, query: Record<string, string | number | null>, signal: AbortSignal): Promise<unknown> {
  const response = await apiFetch(path, {
    params: { query },
    cache: "no-cache",
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
    baseUrl: window.location.origin,
  });
  if (response.status === 404 || response.status === 409 || response.status === 410) throw new MovedOn();
  if (!response.ok) throw new Error("unread");
  return response.json();
}

async function readPage(policy: string, language: TextLanguage, cursor: string | null, signal: AbortSignal): Promise<TextPage> {
  const page = (await siteShapes()).PolicyReadingPage.parse(
    await get(
      `/api/site/policies/${encodeURIComponent(policy)}/reading`,
      { expression_id: language.id, document_revision_id: language.revision, limit: PAGE, cursor },
      signal,
    ),
  );
  if (page.expression_id !== language.id || page.document_revision_id !== language.revision) throw new MovedOn();
  return pageOf(page);
}

/** Where an earlier copy starts in another language; its document says so. */
async function startOf(policy: string, language: TextLanguage, signal: AbortSignal): Promise<string | null> {
  const { reading } = (await siteShapes()).Policy.parse(
    await get(
      `/api/site/policies/${encodeURIComponent(policy)}`,
      { policy_version_id: language.version, expression_id: language.id, document_revision_id: language.revision },
      signal,
    ),
  );
  if (reading?.expression_id !== language.id) throw new MovedOn();
  return reading.next_cursor;
}

/** The languages of one document as far as they are read, and `read`, which reads one of them on, to its end where it can. */
export function useStreams(text: LawText | null): { streamOf: (id: string) => Stream; read: (language: TextLanguage) => Promise<Stream> } {
  const [streams, setStreams] = useState<Readonly<Record<string, Stream>>>(() =>
    text?.first
      ? { [text.shown]: { rows: text.first.blocks, total: text.first.total, next: text.first.next, excerpt: text.first.excerpt, state: "ready" } }
      : {},
  );
  // What the last page left, also for a reader who asks again before the page is drawn anew.
  const latest = useRef(streams);
  const running = useRef(new Map<string, Promise<Stream>>());
  const leaving = useRef<AbortController | null>(null);
  const { revalidate } = useRevalidator();
  const readAgain = useRef(false);
  useEffect(
    () => () => {
      leaving.current?.abort();
      leaving.current = null;
    },
    [],
  );
  const put = (id: string, stream: Stream) => {
    latest.current = { ...latest.current, [id]: stream };
    setStreams(latest.current);
    return stream;
  };
  const run = async (language: TextLanguage, signal: AbortSignal): Promise<Stream> => {
    if (!text) return UNREAD;
    let stream = latest.current[language.id] ?? UNREAD;
    const from = stream.rows.length;
    if (from && !stream.next) return stream;
    stream = put(language.id, { ...stream, state: "busy" });
    try {
      let cursor = stream.next ?? (text.older ? await startOf(text.policy, language, signal) : null);
      do {
        const { blocks, ...page } = await readPage(text.policy, language, cursor, signal);
        cursor = page.next;
        const rows = [...stream.rows, ...blocks];
        stream = put(language.id, { ...page, rows, state: cursor && rows.length - from < AT_ONCE ? "busy" : "ready" });
      } while (stream.state === "busy");
    } catch (error) {
      if (signal.aborted) return stream;
      stream = put(language.id, { ...stream, state: "failed" });
      if (error instanceof MovedOn && !readAgain.current) {
        readAgain.current = true;
        void revalidate();
      }
    }
    return stream;
  };
  return {
    streamOf: (id) => streams[id] ?? UNREAD,
    read: (language) => {
      const started = running.current.get(language.id);
      if (started) return started;
      leaving.current ??= new AbortController();
      const going = run(language, leaving.current.signal).finally(() => running.current.delete(language.id));
      running.current.set(language.id, going);
      return going;
    },
  };
}

/** What changed since the copy `from`. */
export const readChanges = async (policy: string, from: string, signal: AbortSignal): Promise<TextChanges> =>
  changesOf((await siteShapes()).PolicyComparison.parse(await get(`/api/site/policies/${encodeURIComponent(policy)}/compare`, { from }, signal)));
