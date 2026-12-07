// What the reading page shows for its body, from v3's `reading_page` flags (TASK-0900): the same projection the
// site's reading answer makes (packages/backend/src/publication/detail.ts siteItemDetail), so the rewritten page
// lays out the same body section, language switch and notices before the browser reads the text itself.
// tests/reader-item-reading.test.ts holds the two together. No text here: only which texts exist.
import type { z } from "zod";
import type { V3ItemDetail } from "@amp/contracts/http/v3";

type ReadingPage = z.infer<typeof V3ItemDetail>["reading_page"];

export type ReadingView = {
  /** A Chinese translation and its original both exist (or a quoted post has a translation): the 中文/原文 switch shows. */
  hasTranslation: boolean;
  /** The language this address shows: /items/:id the Chinese one, /items/:id/original the original. */
  bodyLanguage: "zh" | "original";
  readingState: "available" | "pending" | "restricted" | "unavailable" | null;
  /** The body this address shows, by kind; null when the item has no body at all. */
  body: { zh: boolean; original: boolean; zhKind: "translation" | "original" | null; complete: boolean } | null;
  /** The browser reads the text from the site: this address has a body in its language. */
  deferred: boolean;
};

export function readingView(page: ReadingPage, original: boolean, hasSocialPost: boolean): ReadingView {
  const body = page.body;
  const hasTranslation = (!!body?.zh && body.zh_kind === "translation" && !!body.original) || page.quote_translated;
  // While a foreign article's Chinese translation is being made, the Chinese address shows the original (TASK-0569).
  const pendingOriginal = !original && page.state === "pending" && !body?.zh && !!body?.original;
  const bodyLanguage = (original || pendingOriginal) && (body?.original || hasSocialPost) ? "original" : "zh";
  const originalPresent = !!body?.original || (body?.zh_kind === "original" && !!body.zh);
  const selected = bodyLanguage === "zh" ? !!body?.zh : originalPresent;
  const shown = body
    ? { zh: bodyLanguage === "zh" && body.zh, original: bodyLanguage === "original" && originalPresent, zhKind: body.zh_kind, complete: body.complete }
    : null;
  return {
    hasTranslation,
    bodyLanguage,
    readingState: selected && !pendingOriginal ? "available" : page.state,
    body: shown,
    deferred: !!shown && (shown.zh || shown.original),
  };
}
