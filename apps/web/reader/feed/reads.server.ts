// What the news lists read on the server: a page of the public v3 feed under the conditions of its address (/api/v3/feed,
// TASK-0905), and beside it, each for a reason of its own and each failing on its own with a short deadline: the hotspot
// board, whose heat and trend are the site's web form only (/api/site/hot, AC-OUT-22); and a quoted post's text, which
// carries the source's redistribution permission, so v3 lists leave it out and the few cards that quote a post read it
// from the site's reading answer (/api/site/items/:id).
import { z } from "zod";
import { V3Feed } from "@amp/contracts/http/v3";
import { canonicalCategoryFilter } from "@amp/contracts/taxonomy";
import { isValidDate } from "@amp/contracts/time";
import { JURISDICTIONS } from "@amp/industry/jurisdictions";
import type { Locale } from "../i18n/locale.ts";
import type { QuotedText } from "../item/body.ts";
import { placeNamer } from "../lib/countries.ts";
import { readSite } from "../lib/api.server.ts";
import type { Card } from "./card.tsx";
import type { HotEntry } from "./hot.tsx";
import { SiteQuote } from "./quote.ts";

/** The list's conditions as the address gives them; their names on the v3 read differ only in `featured` (the address's `selected`). */
function filtersOf(params: URLSearchParams) {
  const value = (name: string) => params.get(name) || null;
  const text = (name: string, longest?: number) => params.get(name)?.trim().slice(0, longest) || null;
  return {
    category: canonicalCategoryFilter(params.get("category")),
    tag: text("tag", 60),
    jurisdiction: text("jurisdiction"),
    q: text("q", 200),
    tab: params.get("tab") === "relevance" ? ("relevance" as const) : ("time" as const),
    source: value("source"),
    mineral: value("mineral"),
    on: value("on"),
    from: value("from"),
    to: value("to"),
    selected: params.get("selected") === "true",
  };
}
export type FeedFilters = ReturnType<typeof filtersOf>;
export type FeedFault = "date" | "range";

/** What an address asks of a list; with a `fault` in its days there is nothing to read. */
export function askedOf(params: URLSearchParams): { filters: FeedFilters; page: number; fault: FeedFault | null } {
  const filters = filtersOf(params);
  const { on, from, to } = filters;
  const fault = [on, from, to].some((day) => day && !isValidDate(day)) ? "date" : from && to && from > to ? "range" : null;
  return {
    // A single day overrides a range, as the site's list reads it (and v3 refuses both together).
    filters: on && !fault ? { ...filters, from: null, to: null } : filters,
    page: Math.max(Number.parseInt(params.get("page") ?? "1", 10) || 1, 1),
    fault,
  };
}

/** A page of the list, of one topic's where one is named. */
export async function readFeed(request: Request, { filters: f, page }: { filters: FeedFilters; page: number }, topic?: string) {
  const { selected, tab, ...same } = f;
  const query = { ...same, topic, page: page > 1 ? page : undefined, tab: tab === "relevance" ? tab : undefined, featured: selected ? "true" : undefined };
  let { body } = await readSite(request, "/api/v3/feed", V3Feed, query);
  // What no title or summary says may still be said in a text.
  const inText = !!f.q && f.tab === "time" && body.total === 0;
  if (inText) ({ body } = await readSite(request, "/api/v3/feed", V3Feed, { ...query, tab: "relevance" }));
  // The answer's stamp is not the list: left out, the same list renders the same page (TASK-0672).
  const { content_version: _version, generated_at: _read, ...feed } = body;
  return { feed, quoted: await readQuotes(request, feed.cards), inText: inText && feed.total > 0 };
}

/** The site's hotspot answer, as much of it as the board shows. */
const SiteHot = z.object({
  entries: z.array(
    z.object({
      rank: z.number(),
      story: z.object({ publicId: z.string().nullable(), title: z.string() }),
      heat: z.number(),
      trend: z.enum(["up", "down", "flat", "new", "unknown"]),
      representative: z.object({ id: z.string() }).nullable(),
    }),
  ),
});

/** The board's first five events (the old lists' strip, loadHotStrip); null when the read fails. */
export function readHot(request: Request): Promise<HotEntry[] | null> {
  return readSite(request, "/api/site/hot", SiteHot, {}, 3000).then(
    (read) =>
      read.body.entries.slice(0, 5).map(
        (e): HotEntry => ({
          rank: e.rank,
          title: e.story.title,
          heat: e.heat,
          trend: e.trend,
          storyId: e.story.publicId,
          itemId: e.representative?.id ?? null,
        }),
      ),
    () => null,
  );
}

/** The place a list is narrowed to, by its name in the page's language. */
export type NamedPlace = { code: string; name: string };
/** From the dictionary: the site's list of places would name it too, but only after counting every report of each. */
export function namedPlace(code: string, locale: Locale): NamedPlace | null {
  const place = JURISDICTIONS.find((one) => one.id === code);
  return place ? { code, name: placeNamer(locale)({ code, label: place.name_zh, kind: place.kind }) } : null;
}

/** The quoted text of each card that quotes a post, read alongside; a failed read leaves that card without it. */
export async function readQuotes(request: Request, cards: Card[]): Promise<Record<string, QuotedText>> {
  const quotes = await Promise.all(
    cards
      .filter((card) => card.item.social_post?.quoted)
      .map((card) =>
        readSite(request, `/api/site/items/${encodeURIComponent(card.item.id)}`, SiteQuote, {}, 3000).then(
          (read) => [card.item.id, read.body.x?.quoted ?? null] as const,
          () => [card.item.id, null] as const,
        ),
      ),
  );
  const quoted: Record<string, QuotedText> = {};
  for (const [id, quote] of quotes) if (quote) quoted[id] = { text: quote.text, translation: quote.translation ?? null };
  return quoted;
}
