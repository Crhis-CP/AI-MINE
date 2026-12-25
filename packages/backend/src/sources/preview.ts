// What a source would bring in, read once without storing anything.
import { fetchJsonList } from "./json-list.ts";
import { fetchRss } from "./rss.ts";
import { assertSupportedConfig } from "./config-keys.ts";
import type { SourceRow } from "./types.ts";
import { allowed, fetchWebList } from "./web-list.ts";
import { withSourceCrawl } from "../acquisition/crawl.ts";
import { CrawlDeferred } from "../acquisition/pacing.ts";

/** Fetches a source (saved or draft) and returns what its list has and the first of what it would collect, without storing anything. */
async function previewSourceUnpaced(draft: Pick<SourceRow, "id" | "kind" | "config"> & Partial<SourceRow>) {
  const source = { name: draft.id, enabled: true, cursor: null, tier: "T2", participation_mode: "editorial", ...draft } as SourceRow;
  assertSupportedConfig(source.kind, source.config);
  const started = Date.now();
  let candidates: Awaited<ReturnType<typeof fetchWebList>>;
  if (source.kind === "rss") candidates = (await fetchRss(source, { force: true })).candidates;
  else if (source.kind === "web_list") candidates = await fetchWebList(source);
  else if (source.kind === "json_list") candidates = await fetchJsonList(source);
  else throw new Error(`preview is not available for ${source.kind} sources`);
  return {
    ms: Date.now() - started,
    count: candidates.length,
    items: candidates
      .filter(({ url }) => allowed(url, source))
      .slice(0, 20)
      .map((c) => ({ title: c.title, url: c.url, publishedAt: c.publishedAt?.toISOString() ?? null, excerpt: (c.excerpt ?? c.bodyText ?? "").slice(0, 200) })),
  };
}

export async function previewSource(draft: Parameters<typeof previewSourceUnpaced>[0]) {
  const source = { name: draft.id, enabled: true, cursor: null, tier: "T2", participation_mode: "editorial", lane: "news", ...draft } as SourceRow;
  try {
    return await withSourceCrawl(source, `preview:${source.id}`, () => previewSourceUnpaced(draft), { signal: source.collectionSignal });
  } catch (error) {
    if (error instanceof CrawlDeferred) return { ms: 0, count: 0, items: [], status: "deferred", retryAt: error.retryAt.toISOString(), reason: error.reason };
    throw error;
  }
}
