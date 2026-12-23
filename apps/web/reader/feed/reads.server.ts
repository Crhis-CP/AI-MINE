// The side reads the news lists make on the server beside their v3 list (TASK-0906, TASK-0907), each for a reason of its
// own and each failing on its own with a short deadline: the hotspot board's heat and trend are the site's web form only
// (/api/site/hot, AC-OUT-22); a quoted post's text carries the source's redistribution permission, so v3 lists leave it
// out and the few cards that quote a post read it from the site's reading answer (/api/site/items/:id); the name of the
// place a list is narrowed to is in the site's list of places (/api/site/jurisdictions).
import { z } from "zod";
import { schemas as publicSchemas } from "@amp/contracts/http/public";
import type { Locale } from "../i18n/locale.ts";
import type { QuotedText } from "../item/body.ts";
import { placeNamer } from "../item/words.ts";
import { readSite } from "../lib/api.server.ts";
import type { Card } from "./card.tsx";
import type { HotEntry } from "./hot.tsx";
import { SiteQuote } from "./quote.ts";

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
/** One the list of places does not name, or that could not be read, is left to the browser, which reads the same list. */
export async function readPlace(request: Request, code: string, locale: Locale): Promise<NamedPlace | null> {
  const places = await readSite(request, "/api/site/jurisdictions", publicSchemas.PolicyJurisdictionList, {}, 3000).then(
    (read) => read.body,
    () => [],
  );
  const place = places.find((one) => one.code === code);
  return place ? { code, name: placeNamer(locale)(place) } : null;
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
