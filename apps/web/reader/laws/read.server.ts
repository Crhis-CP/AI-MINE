// How the laws' pages are read on the server (TASK-1071). A list's blocks are read each on its own, so that one the
// service does not answer for leaves only its own place empty.
import { data } from "react-router";
import { readerPageHeaders } from "../../app/lib/api.server.ts";
import { markDegraded } from "../../app/lib/cache.server.ts";

/** A block's answer, or null where it could not be read; no cache keeps the page without it. */
export async function block<T>(read: Promise<{ body: T }>): Promise<T | null> {
  try {
    return (await read).body;
  } catch {
    markDegraded();
    return null;
  }
}

/** The page with what could be read; `whole` is false where its own list is missing. */
export function page<T>(content: T, whole: boolean) {
  return data(content, whole ? { headers: readerPageHeaders() } : { status: 503, headers: { "Cache-Control": "no-store" } });
}
